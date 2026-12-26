import {
  applyChangeSet,
  executeRevert,
  getRow,
  revertConflicts,
  rowsIn,
  toRowSet,
} from "~/domain/change-sets";
import {
  AccountingError,
  executeWithChanges,
  projectBook,
  type BudgetProjection,
  type Command,
  type LedgerCommand,
  type RevertCommand,
} from "~/domain/engine";
import {
  rowKey,
  rowsToPersonalLedger,
  sameJson,
  type ChangeSet,
  type RowSet,
  type WireRow,
} from "~/domain/rows";
import type { PersonalLedger } from "~/domain/shared-ledger";
import { budgetDay, prepareUserCommand } from "~/domain/user-command";
import type { ExecuteResult, PullResult, SyncErrorKind } from "./transport";

// One tab's copy of the signed-in partner's budget (ADR 0006). The confirmed
// rows come only from the server; commands the server has not confirmed yet
// wait in an ordered queue and are replayed through the same engine on top
// of them, so the browser shows every change at once and the server stays
// the authority. The Outbox sends the queue and the SyncController brings
// in rows; this class only holds state and publishes it.

export type Settled =
  | { ok: true; revision: number }
  | { ok: false; kind: SyncErrorKind | "local"; message: string };

export type RunOptions = {
  /** What the change did, for toasts and the undo history. */
  summary: string;
  /** Called once, when the server confirms or refuses the command. */
  onSettled?: (result: Settled) => void;
  /** Preview the command normally, but save through a specialized route. */
  send?: (baseRevision: number) => Promise<ExecuteResult>;
  /** Operations initiated by one gesture share its history entry. */
  action?: string;
};

export type RunResult =
  { ok: true; operationId: string } | { ok: false; message: string };

/** A command not confirmed yet, as the interface shows it. */
export type PendingView = {
  operationId: string;
  summary: string;
  /** The change shows on screen; false while only the server can apply it. */
  previewed: boolean;
};

export type HistoryView = { actionId: string; label: string };

export type SyncState = {
  /** Pulls keep failing; the numbers may be out of date. */
  refreshFailed: boolean;
  /** Sending keeps failing; commands wait and are retried. */
  savingPaused: boolean;
  /** The server needs a newer version of the app. */
  staleClient: boolean;
  /** The user is signed out or may no longer use Caishen. */
  signedOut: boolean;
};

export type BudgetSnapshot = SyncState & {
  /** loading until rows arrive; empty when the user has no budget. */
  status: "loading" | "ready" | "empty";
  /** The confirmed revision. */
  revision: number | null;
  /** The budget as shown: confirmed rows plus the pending commands. */
  ledger: PersonalLedger | null;
  importState: (
    connectionId: string,
    logicalId: string,
  ) => {
    resolvedFingerprint: string | null;
    record: unknown;
  } | null;
  pending: readonly PendingView[];
  undo: HistoryView | null;
  redo: HistoryView | null;
};

export type Notice =
  | {
      kind: "refused";
      operationId: string;
      summary: string;
      reason: SyncErrorKind | "local";
      message: string;
    }
  /** An undo or redo entry can no longer apply and was removed. */
  | { kind: "historyExpired"; operationId: string };

/** Confirmed rows the store took in, for storage and other tabs. */
export type Commit = {
  /** The revision the change applies on top of; null replaces everything. */
  since: number | null;
  revision: number;
  /** The rows that changed, or every row when `since` is null. */
  rows: WireRow[];
  /** Every confirmed row after the change. */
  snapshot: RowSet;
  /** The server's change set, when the commit is exactly one operation. */
  changeSet?: ChangeSet;
  source: "server" | "tab" | "storage";
};

type Step = { ledger: PersonalLedger; rows: RowSet; changeSet: ChangeSet };

export type PendingOperation = {
  readonly operationId: string;
  readonly summary: string;
  /** The command, or null for an operation only the server can apply. */
  readonly command: LedgerCommand | null;
  readonly send: ((baseRevision: number) => Promise<ExecuteResult>) | null;
  /** For a revert: the change set it restores in this browser. */
  revertTarget?: ChangeSet;
  readonly preview?: ChangeSet;
  readonly onSettled?: (result: Settled) => void;
  /** Imports whose preview created a transaction this operation edits. */
  readonly dependencies: readonly string[];
  settled: boolean;
  /** The server applied it at this revision; its rows have not arrived. */
  confirmedAt: number | null;
  /** Failed sends since the last answer from the server. */
  failures: number;
};

type HistoryOperation = {
  operationId: string;
  changeSet: ChangeSet;
};
type HistoryEntry = {
  actionId: string;
  label: string;
  operations: HistoryOperation[];
};

export type BudgetStoreOptions = {
  userId: string;
  now?: () => Date;
  newId?: () => string;
};

const noRows: RowSet = new Map();

export class BudgetStore {
  readonly userId: string;
  private readonly now: () => Date;
  private readonly newId: () => string;

  private revision: number | null = null;
  private confirmedRows: RowSet = noRows;
  private confirmedLedger: PersonalLedger | null = null;
  private pending: PendingOperation[] = [];
  private optimisticLedger: PersonalLedger | null = null;
  private optimisticRows: RowSet = noRows;
  private steps = new Map<string, Step>();
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private sync: SyncState = {
    refreshFailed: false,
    savingPaused: false,
    staleClient: false,
    signedOut: false,
  };
  // The server said the user has no budget.
  private noBudget = false;

  private snapshot: BudgetSnapshot;
  private dirty = false;
  private readonly listeners = new Set<() => void>();
  private readonly noticeListeners = new Set<(notice: Notice) => void>();
  private readonly commitListeners = new Set<(commit: Commit) => void>();
  private readonly noBudgetListeners = new Set<() => void>();
  private readonly projections = new WeakMap<
    PersonalLedger,
    Map<string, BudgetProjection>
  >();

  constructor(options: BudgetStoreOptions) {
    this.userId = options.userId;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => crypto.randomUUID());
    this.snapshot = this.buildSnapshot();
  }

  // Reading -----------------------------------------------------------------

  /** For useSyncExternalStore: listeners run once per microtask at most. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): BudgetSnapshot => this.snapshot;

  onNotice(listener: (notice: Notice) => void): () => void {
    this.noticeListeners.add(listener);
    return () => this.noticeListeners.delete(listener);
  }

  onCommit(listener: (commit: Commit) => void): () => void {
    this.commitListeners.add(listener);
    return () => this.commitListeners.delete(listener);
  }

  /** The server said this user has no budget; stored rows must go. */
  onNoBudget(listener: () => void): () => void {
    this.noBudgetListeners.add(listener);
    return () => this.noBudgetListeners.delete(listener);
  }

  get confirmedRevision(): number | null {
    return this.revision;
  }

  /** Syncing has stopped until the page reloads or the user signs in. */
  get halted(): boolean {
    return this.sync.staleClient || this.sync.signedOut;
  }

  /** The month as shown, computed once per ledger, month, and current month. */
  month(month: string): BudgetProjection | null {
    const ledger = this.snapshot.ledger;
    if (!ledger) return null;
    const current = budgetDay(
      ledger.budget.settings.timezone,
      this.now(),
    ).slice(0, 7);
    let months = this.projections.get(ledger);
    if (!months)
      this.projections.set(
        ledger,
        (months = new Map<string, BudgetProjection>()),
      );
    const key = `${month} ${current}`;
    let projection = months.get(key);
    if (!projection) {
      projection = projectBook(ledger, this.userId, month, current);
      months.set(key, projection);
    }
    return projection;
  }

  // Commands ----------------------------------------------------------------

  /**
   * Shows a command at once and queues it for the server. A command the
   * engine refuses here is refused inline and never sent.
   */
  run(input: Command, options: RunOptions): RunResult {
    const ledger = this.optimisticLedger;
    if (!ledger) return { ok: false, message: "The budget is still loading" };
    let command: Command;
    let step: Step;
    try {
      command = prepareUserCommand(ledger.budget, input, this.now());
      step = this.apply(ledger, this.optimisticRows, command);
    } catch (error) {
      if (error instanceof AccountingError)
        return { ok: false, message: error.message };
      throw error;
    }
    if (this.pending.some((op) => op.operationId === command.id))
      return { ok: false, message: "This change was already sent" };
    this.push(
      {
        command,
        summary: options.summary,
        onSettled: options.onSettled,
        send: options.send,
      },
      step,
    );
    this.remember(step.changeSet, options);
    this.changed();
    return { ok: true, operationId: command.id };
  }

  runChange(
    change: (rows: RowSet) => ChangeSet,
    options: RunOptions & { send: NonNullable<RunOptions["send"]> },
  ): RunResult {
    if (!this.optimisticLedger)
      return { ok: false, message: "The budget is still loading" };
    try {
      const preview = change(this.optimisticRows);
      if (this.pending.some((op) => op.operationId === preview.operationId))
        return { ok: false, message: "This change was already sent" };
      const step = this.previewStep(
        this.optimisticLedger,
        this.optimisticRows,
        preview,
      );
      this.push(
        {
          command: null,
          operationId: preview.operationId,
          preview,
          send: options.send,
          summary: options.summary,
          onSettled: options.onSettled,
        },
        step,
      );
      this.remember(preview, options);
      this.changed();
      return { ok: true, operationId: preview.operationId };
    } catch (error) {
      if (error instanceof AccountingError)
        return { ok: false, message: error.message };
      throw error;
    }
  }

  private remember(changeSet: ChangeSet, options: RunOptions) {
    const actionId = options.action ?? changeSet.operationId;
    const operation = { operationId: changeSet.operationId, changeSet };
    const latest = this.undoStack.at(-1);
    if (latest?.actionId === actionId) latest.operations.push(operation);
    else
      this.undoStack.push({
        actionId,
        label: options.summary,
        operations: [operation],
      });
    this.redoStack = [];
  }

  /**
   * Queues an operation only the server can apply (bank imports, joining,
   * onboarding). Nothing changes on screen until its rows arrive.
   */
  runOnServer(
    operationId: string,
    send: (baseRevision: number) => Promise<ExecuteResult>,
    options: RunOptions,
  ): RunResult {
    if (this.revision === null)
      return { ok: false, message: "The budget is still loading" };
    this.push({
      command: null,
      send,
      operationId,
      summary: options.summary,
      onSettled: options.onSettled,
    });
    this.changed();
    return { ok: true, operationId };
  }

  /** Null when there is nothing to undo. */
  undo(onSettled?: RunOptions["onSettled"]): RunResult | null {
    return this.travel(this.undoStack, this.redoStack, onSettled);
  }

  /** Null when there is nothing to redo. */
  redo(onSettled?: RunOptions["onSettled"]): RunResult | null {
    return this.travel(this.redoStack, this.undoStack, onSettled);
  }

  // Undo is a revert of the latest entry and redo the revert of that revert.
  // Either queues behind a target the server has not confirmed yet.
  private travel(
    from: HistoryEntry[],
    to: HistoryEntry[],
    onSettled: RunOptions["onSettled"],
  ): RunResult | null {
    const entry = from.at(-1);
    if (!entry || !this.optimisticLedger) return null;
    const reverts: { command: RevertCommand; target: ChangeSet; step: Step }[] =
      [];
    let rows = this.optimisticRows;
    try {
      for (const operation of [...entry.operations].reverse()) {
        const target =
          this.steps.get(operation.operationId)?.changeSet ??
          operation.changeSet;
        const command: RevertCommand = {
          type: "revert",
          id: this.newId(),
          targetOperationId: operation.operationId,
        };
        const step = this.revertStep(rows, command, target);
        reverts.push({ command, target, step });
        rows = step.rows;
      }
    } catch (error) {
      if (!(error instanceof AccountingError)) throw error;
      from.pop();
      this.changed();
      return { ok: false, message: error.message };
    }
    from.pop();
    let remaining = reverts.length;
    let failure: Extract<Settled, { ok: false }> | undefined;
    const operations: HistoryOperation[] = [];
    for (const { command, target, step } of reverts) {
      this.push(
        {
          command,
          summary: entry.label,
          revertTarget: target,
          onSettled: (result) => {
            if (!result.ok) failure ??= result;
            if (--remaining === 0) onSettled?.(failure ?? result);
          },
        },
        step,
      );
      operations.push({ operationId: command.id, changeSet: step.changeSet });
    }
    to.push({ actionId: entry.actionId, label: entry.label, operations });
    this.changed();
    return { ok: true, operationId: reverts.at(-1)!.command.id };
  }

  private push(
    op: Pick<
      PendingOperation,
      "summary" | "onSettled" | "revertTarget" | "preview"
    > &
      (
        | {
            command: LedgerCommand & { id: string };
            send?: PendingOperation["send"];
          }
        | {
            command: null;
            operationId: string;
            send: PendingOperation["send"];
          }
      ),
    step?: Step,
  ) {
    const operationId = op.command ? op.command.id : op.operationId;
    const dependencies = this.pending
      .filter((pending) => {
        if (!pending.send || !pending.command || !step) return false;
        const imported = this.steps.get(pending.operationId)?.changeSet;
        return imported?.after.some(
          (row, index) =>
            row.table === "transaction" &&
            imported.before[index]!.deleted &&
            step.changeSet.before.some(
              (before) =>
                before.table === row.table &&
                before.id === row.id &&
                !before.deleted,
            ),
        );
      })
      .map((pending) => pending.operationId);
    this.pending.push({
      operationId,
      summary: op.summary,
      command: op.command,
      send: op.send ?? null,
      revertTarget: op.revertTarget,
      onSettled: op.onSettled,
      preview: op.preview,
      dependencies,
      settled: false,
      confirmedAt: null,
      failures: 0,
    });
    if (step) {
      this.steps.set(operationId, step);
      this.optimisticLedger = step.ledger;
      this.optimisticRows = step.rows;
    }
  }

  // Engine ------------------------------------------------------------------

  private apply(
    ledger: PersonalLedger,
    rows: RowSet,
    command: LedgerCommand,
    revertTarget?: ChangeSet,
  ): Step {
    if (command.type === "revert") {
      if (!revertTarget) throw new AccountingError("Undo access denied");
      return this.revertStep(rows, command, revertTarget);
    }
    const result = executeWithChanges(ledger, this.userId, command);
    // Operations are recorded on the server; a ledger built from rows has
    // no audit, so neither does one the browser computed.
    result.book.audit = [];
    return {
      ledger: result.book,
      rows: applyChangeSet(rows, result.changeSet),
      changeSet: result.changeSet,
    };
  }

  private revertStep(
    rows: RowSet,
    command: RevertCommand,
    target: ChangeSet,
  ): Step {
    const result = executeRevert(rows, command, target, this.userId);
    return {
      ledger: result.book as PersonalLedger,
      rows: result.rows,
      changeSet: result.changeSet,
    };
  }

  private previewStep(
    ledger: PersonalLedger,
    rows: RowSet,
    changeSet: ChangeSet,
  ): Step {
    if (revertConflicts(rows, { ...changeSet, after: changeSet.before }).length)
      throw new AccountingError(
        "This changed again since, so it can't be previewed",
      );
    const next = applyChangeSet(rows, changeSet);
    const budget = changeSet.after.every((row) => row.table === "bankImport")
      ? ledger
      : this.buildLedger(next);
    if (!budget) throw new AccountingError("The budget is still loading");
    return { ledger: budget, rows: next, changeSet };
  }

  /**
   * Rebuilds what is shown: the confirmed ledger with every pending command
   * applied in order. A command that no longer applies here is still sent;
   * only its preview is skipped.
   */
  private replay() {
    let ledger = this.confirmedLedger;
    let rows = this.confirmedRows;
    this.steps = new Map();
    if (ledger)
      for (const op of this.pending) {
        if (!op.command && !op.preview) continue;
        try {
          const target =
            op.command?.type === "revert"
              ? (this.steps.get(op.command.targetOperationId)?.changeSet ??
                op.revertTarget)
              : undefined;
          const step: Step = op.command
            ? this.apply(ledger, rows, op.command, target)
            : this.previewStep(ledger, rows, op.preview!);
          this.steps.set(op.operationId, step);
          ledger = step.ledger;
          rows = step.rows;
        } catch {
          // The server decides; its answer settles the command.
        }
      }
    this.optimisticLedger = ledger;
    this.optimisticRows = rows;
  }

  /**
   * After the server confirmed the first pending command exactly as
   * previewed, the rest of the queue was already computed on top of the
   * confirmed ledger. Only the revisions on their rows change.
   */
  private keepSteps() {
    let ledger = this.confirmedLedger;
    let rows = this.confirmedRows;
    const steps = new Map<string, Step>();
    for (const op of this.pending) {
      const step = this.steps.get(op.operationId);
      if (!step) continue;
      rows = applyChangeSet(rows, step.changeSet);
      ledger = step.ledger;
      steps.set(op.operationId, { ...step, rows });
    }
    this.steps = steps;
    this.optimisticLedger = ledger;
    this.optimisticRows = rows;
  }

  // From the server ---------------------------------------------------------

  /** Rows read from this browser's storage, shown until a pull confirms them. */
  hydrate(revision: number, rows: Iterable<WireRow>) {
    if (this.revision !== null) return;
    const set = toRowSet(rows);
    this.advance(set, revision, {
      commit: {
        since: null,
        revision,
        rows: [],
        snapshot: set,
        source: "storage",
      },
    });
  }

  /** The next operation to send, oldest first. */
  nextToSend(): PendingOperation | undefined {
    return this.pending.find((op) => op.confirmedAt === null);
  }

  /**
   * Takes in the server's answer to an operation. Returns "pull" when the
   * server is ahead of the revision the change set applies to.
   */
  confirm(operationId: string, result: ExecuteResult): "done" | "pull" {
    const op = this.pending.find((item) => item.operationId === operationId);
    if (!op || this.revision === null) return "done";
    this.recordAnswer(op);
    if (result.changeSet) this.replaceHistory(operationId, result.changeSet);
    this.settle(op, { ok: true, revision: result.revision });
    const base = this.revision;
    if (result.revision <= base) {
      this.remove(op);
      this.replay();
      this.changed();
      return "done";
    }
    if (!result.changeSet || result.revision !== base + 1) {
      op.confirmedAt = result.revision;
      this.changed();
      return "pull";
    }
    // Usually the server wrote exactly what this browser previewed, and the
    // ledger it computed is the confirmed one.
    const step = this.steps.get(operationId);
    const reuse =
      this.pending[0] === op &&
      step &&
      sameChanges(step.changeSet, result.changeSet);
    this.remove(op);
    this.advance(
      applyChangeSet(this.confirmedRows, result.changeSet),
      base + 1,
      {
        ledger: reuse ? step.ledger : undefined,
        commit: {
          since: base,
          revision: base + 1,
          rows: result.changeSet.after,
          snapshot: noRows,
          changeSet: result.changeSet,
          source: "server",
        },
      },
    );
    return "done";
  }

  /** The server refused the operation: its preview and history go. */
  refuse(operationId: string, kind: SyncErrorKind, message: string) {
    const op = this.pending.find((item) => item.operationId === operationId);
    if (!op) return;
    const refused = new Set([operationId]);
    // Edits of an import preview must not become standalone purchases if
    // the bank refuses the import. Undo and redo depend on their target too.
    for (const other of this.pending)
      if (
        other.dependencies.some((id) => refused.has(id)) ||
        (other.command?.type === "revert" &&
          refused.has(other.command.targetOperationId))
      )
        refused.add(other.operationId);
    for (const item of this.pending.filter((p) => refused.has(p.operationId))) {
      this.remove(item);
      this.settle(item, { ok: false, kind, message });
      if (item === op)
        this.notify({
          kind: "refused",
          operationId: item.operationId,
          summary: item.summary,
          reason: kind,
          message,
        });
    }
    const retain = (entry: HistoryEntry) => {
      entry.operations = entry.operations.filter(
        (operation) => !refused.has(operation.operationId),
      );
      return entry.operations.length > 0;
    };
    this.undoStack = this.undoStack.filter(retain);
    this.redoStack = this.redoStack.filter(retain);
    this.replay();
    this.changed();
  }

  /** A failed send; returns how many have failed in a row. */
  recordFailure(operationId: string): number {
    const op = this.pending.find((item) => item.operationId === operationId);
    if (!op) return 0;
    op.failures++;
    return op.failures;
  }

  private recordAnswer(op: PendingOperation) {
    op.failures = 0;
  }

  /** Rows from a pull, taken in whole: one change, one publish. */
  applyPull(result: Omit<PullResult, "nextCursor" | "cursor">) {
    const base = this.revision;
    const confirmed = new Set(result.confirmedOperationIds);
    for (const op of this.pending)
      if (confirmed.has(op.operationId)) {
        op.confirmedAt = Math.min(op.confirmedAt ?? Infinity, result.revision);
        this.settle(op, { ok: true, revision: result.revision });
      }
    if (base !== null && !result.reset && result.revision <= base) {
      // Nothing newer than what this tab holds; only confirmations.
      if (!this.dropConfirmed()) return;
      this.replay();
      this.changed();
      return;
    }
    const replace = result.reset || base === null;
    const rows = replace
      ? toRowSet(result.rows)
      : applyChangeSet(this.confirmedRows, {
          operationId: "",
          revision: result.revision,
          after: result.rows,
          before: [],
        });
    this.advance(rows, result.revision, {
      commit: {
        since: replace ? null : base,
        revision: result.revision,
        rows: result.rows,
        snapshot: noRows,
        source: "server",
      },
    });
  }

  /**
   * The server holds no budget for this user. Nothing is shown or sent
   * until a pull brings one.
   */
  markNoBudget() {
    this.noBudget = true;
    if (this.revision !== null) {
      this.revision = null;
      this.confirmedRows = noRows;
      this.confirmedLedger = null;
      this.replay();
    }
    for (const listener of this.noBudgetListeners) listener();
    this.changed();
  }

  /**
   * A change set another tab confirmed. Returns false when it does not
   * follow the revision held here, so the caller pulls instead.
   */
  applyFromTab(changeSet: ChangeSet): boolean {
    if (this.revision === null) return false;
    if (changeSet.revision <= this.revision) return true;
    if (changeSet.revision !== this.revision + 1) return false;
    this.advance(
      applyChangeSet(this.confirmedRows, changeSet),
      changeSet.revision,
      {
        commit: {
          since: this.revision,
          revision: changeSet.revision,
          rows: changeSet.after,
          snapshot: noRows,
          changeSet,
          source: "tab",
        },
      },
    );
    return true;
  }

  setSync(state: Partial<SyncState>) {
    const next = { ...this.sync, ...state };
    if (
      Object.keys(next).every(
        (key) =>
          next[key as keyof SyncState] === this.sync[key as keyof SyncState],
      )
    )
      return;
    this.sync = next;
    this.changed();
  }

  private advance(
    rows: RowSet,
    revision: number,
    { ledger, commit }: { ledger?: PersonalLedger; commit: Commit },
  ) {
    this.confirmedRows = rows;
    this.revision = revision;
    this.noBudget = false;
    this.confirmedLedger = ledger ?? this.buildLedger(rows);
    const dropped = this.dropConfirmed();
    this.expireHistory();
    if (ledger && !dropped) this.keepSteps();
    else this.replay();
    const event = { ...commit, snapshot: rows };
    for (const listener of this.commitListeners) listener(event);
    // Before React subscribes, the first read can already see the saved
    // month. Later changes still publish together in one microtask.
    if (commit.source === "storage" && !this.listeners.size)
      this.snapshot = this.buildSnapshot();
    else this.changed();
  }

  private buildLedger(rows: RowSet): PersonalLedger | null {
    const settings = getRow(rows, "budgetSettings", rowKey(this.userId));
    return settings && !settings.deleted
      ? rowsToPersonalLedger(rowsIn(rows), this.userId)
      : null;
  }

  /** Removes operations whose rows have arrived; returns whether any did. */
  private dropConfirmed(): boolean {
    const revision = this.revision ?? -1;
    const arrived = this.pending.filter(
      (item) => item.confirmedAt !== null && item.confirmedAt <= revision,
    );
    for (const op of arrived) this.remove(op);
    return arrived.length > 0;
  }

  // History -----------------------------------------------------------------

  private replaceHistory(operationId: string, changeSet: ChangeSet) {
    for (const entry of [...this.undoStack, ...this.redoStack])
      for (const operation of entry.operations)
        if (operation.operationId === operationId)
          operation.changeSet = changeSet;
    for (const op of this.pending)
      if (
        op.command?.type === "revert" &&
        op.command.targetOperationId === operationId
      )
        op.revertTarget = changeSet;
  }

  /**
   * Removes entries whose rows changed again after confirmation, by a
   * partner, another tab, or a later command: the server would refuse them.
   */
  private expireHistory() {
    const pending = new Set(this.pending.map((op) => op.operationId));
    const live = (entry: HistoryEntry) => {
      if (
        entry.operations.some((operation) => pending.has(operation.operationId))
      )
        return true;
      let rows = this.confirmedRows;
      for (let i = entry.operations.length - 1; i >= 0; i--) {
        const operation = entry.operations[i]!;
        if (revertConflicts(rows, operation.changeSet).length) {
          this.notify({
            kind: "historyExpired",
            operationId: operation.operationId,
          });
          return false;
        }
        // Only earlier operations in the same action need the restored rows.
        if (i > 0)
          rows = applyChangeSet(rows, {
            ...operation.changeSet,
            after: operation.changeSet.before,
          });
      }
      return true;
    };
    this.undoStack = this.undoStack.filter(live);
    this.redoStack = this.redoStack.filter(live);
  }

  // Bookkeeping -------------------------------------------------------------

  private remove(op: PendingOperation) {
    this.pending = this.pending.filter((item) => item !== op);
  }

  private settle(op: PendingOperation, result: Settled) {
    if (op.settled) return;
    op.settled = true;
    op.onSettled?.(result);
  }

  private notify(notice: Notice) {
    for (const listener of this.noticeListeners) listener(notice);
  }

  // Every change marks the snapshot dirty; subscribers hear about it once,
  // after the current task's synchronous work.
  private changed() {
    if (this.dirty) return;
    this.dirty = true;
    queueMicrotask(() => {
      this.dirty = false;
      this.snapshot = this.buildSnapshot();
      for (const listener of this.listeners) listener();
    });
  }

  private buildSnapshot(): BudgetSnapshot {
    const view = (entry: HistoryEntry | undefined) =>
      entry ? { actionId: entry.actionId, label: entry.label } : null;
    const rows = this.optimisticRows;
    return {
      ...this.sync,
      status:
        this.revision === null
          ? this.noBudget
            ? "empty"
            : "loading"
          : this.confirmedLedger
            ? "ready"
            : "empty",
      revision: this.revision,
      ledger: this.optimisticLedger,
      importState: (connectionId, logicalId) => {
        const row = getRow(
          rows,
          "bankImport",
          rowKey(this.userId, connectionId, logicalId),
        );
        if (row?.table !== "bankImport" || row.deleted || !row.data)
          return null;
        const resolved = row.data.resolved;
        const resolvedFingerprint =
          resolved &&
          typeof resolved === "object" &&
          "fingerprint" in resolved &&
          typeof resolved.fingerprint === "string"
            ? resolved.fingerprint
            : null;
        return { resolvedFingerprint, record: row.data.record };
      },
      pending: this.pending.map((op) => ({
        operationId: op.operationId,
        summary: op.summary,
        previewed: this.steps.has(op.operationId),
      })),
      undo: view(this.undoStack.at(-1)),
      redo: view(this.redoStack.at(-1)),
    };
  }
}

// Whether two change sets write the same rows with the same content.
function sameChanges(local: ChangeSet, server: ChangeSet): boolean {
  if (local.after.length !== server.after.length) return false;
  const written = new Map(
    server.after.map((row) => [`${row.table} ${row.id}`, row]),
  );
  return local.after.every((row) => {
    const other = written.get(`${row.table} ${row.id}`);
    return other?.deleted === row.deleted && sameJson(other.data, row.data);
  });
}
