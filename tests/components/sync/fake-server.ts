import type { CommandInput } from "../../domain/fixtures/command";
import { TRPCError } from "@trpc/server";
import type { RouterInputs } from "~/trpc/react";
import {
  applyChangeSet,
  composeChangeSets,
  changeSetVisibleTo,
  changesOnlyBudgetOf,
  executeRevert,
  rowsIn,
  stampChangeSet,
  toRowSet,
} from "~/domain/change-sets";
import { canonicalJson } from "~/domain/canonical-json";
import { rejectImportChange } from "~/domain/bank-import-rejection";
import { MINIMUM_CLIENT_FORMAT } from "~/domain/client-format";
import { prepareUserCommand } from "~/domain/user-command";
import {
  AccountingError,
  addMember,
  createBook,
  execute,
  executeWithChanges,
  ledgerCommandSchema,
  projectBook,
  type Book,
  type Command,
  type LedgerCommand,
} from "~/domain/engine";
import {
  bookToRows,
  rowKey,
  type WireRow,
  diffRows,
  rowsToBook,
  rowsToPersonalLedger,
  rowVisibleTo,
  type ChangeSet,
  type RowSet,
} from "~/domain/rows";
import {
  SyncError,
  type ExecuteInput,
  type ExecuteResult,
  type PullInput,
  type PullResult,
  type SyncTransport,
} from "~/components/sync/transport";

// The sync contract (ADR 0006) served by the real engine over rows, as the
// server does: each command runs against the household, its change set is
// stamped with the next revision and written, and every answer is filtered
// to what the viewer's browser holds.

type Operation = {
  actorId: string;
  hash: string;
  revision: number;
  changeSet: ChangeSet;
};

// The format number a browser's build starts with, as sync.pull reads it
// (src/server/services/pull.ts).
function clientFormat(build: string) {
  const format = Number(/^(\d+):/.exec(build)?.[1]);
  return Number.isSafeInteger(format) ? format : 0;
}

export class FakeServer {
  revision = 0;
  rows: RowSet;
  readonly operations = new Map<string, Operation>();
  /** Rows per pull page. */
  pageSize = Number.POSITIVE_INFINITY;
  /** Pulls since an older revision than this reset the browser. */
  oldestDelta = 0;
  /** Whether a retried operation's change set is still kept. */
  keepsChangeSets = true;
  readonly executed: { actorId: string; input: ExecuteInput }[] = [];
  /** Pulls from a browser of an older format are answered staleClient. */
  minimumFormat = MINIMUM_CLIENT_FORMAT;
  readonly pulls: { viewerId: string; input: PullInput }[] = [];
  /** Runs as each pull page is asked for, before the server reads it. */
  onPull?: (input: PullInput) => void;
  /** People who haven't created a budget yet. */
  readonly withoutBudget = new Set<string>();

  constructor(book: Book) {
    this.rows = toRowSet(bookToRows(book));
  }

  book(): Book {
    return rowsToBook(rowsIn(this.rows));
  }

  seedImports(
    userId: string,
    imports: { connectionId: string; logicalId: string }[],
  ) {
    const rows: WireRow[] = imports.flatMap((item, sort) => {
      const id = rowKey(userId, item.connectionId, item.logicalId);
      if (this.rows.get("bankImport")?.has(id)) return [];
      return [
        {
          table: "bankImport",
          id,
          revision: this.revision,
          deleted: false,
          data: {
            userId,
            sort,
            connectionId: item.connectionId,
            logicalId: item.logicalId,
            record: { id: item.logicalId },
          },
        },
      ];
    });
    this.rows = applyChangeSet(this.rows, {
      operationId: "",
      revision: this.revision,
      before: [],
      after: rows,
    });
  }

  rejectImport(
    userId: string,
    input: RouterInputs["budget"]["resolveImport"],
  ): ExecuteResult {
    const { operationId, expectedFingerprint } = input;
    if (
      !operationId ||
      !expectedFingerprint ||
      input.command ||
      input.review ||
      input.existingTransactionId
    )
      throw new SyncError("rejected", "Invalid bank import rejection.");
    const hash = canonicalJson({
      type: "bank.import.reject",
      id: operationId,
      connectionId: input.connectionId,
      logicalId: input.logicalId,
      fingerprint: expectedFingerprint,
    });
    const previous = this.operations.get(operationId);
    if (previous) return this.earlier(previous, userId, hash);
    if (input.expectedRevision !== this.revision)
      throw new SyncError(
        "conflict",
        "Your budget changed. Refresh before rejecting this import.",
        this.revision,
      );
    const changeSet = {
      ...rejectImportChange(
        this.rows,
        userId,
        input.connectionId,
        input.logicalId,
        expectedFingerprint,
        input.decidedAt ?? new Date().toISOString(),
      ),
      operationId,
    };
    return {
      ...this.commit(userId, hash, changeSet),
      rebased: false,
    };
  }

  resolveImportRow(
    userId: string,
    input: {
      connectionId: string;
      logicalId: string;
      expectedFingerprint?: string;
      command?: Command;
    },
    result: ExecuteResult,
  ): ExecuteResult {
    if (
      !result.changeSet ||
      !input.command ||
      !("transactionId" in input.command)
    )
      return result;
    const row = this.rows
      .get("bankImport")
      ?.get(rowKey(userId, input.connectionId, input.logicalId));
    if (row?.table !== "bankImport" || !row.data) return result;
    const changeSet = composeChangeSets(result.changeSet.operationId, [
      result.changeSet,
      {
        operationId: "",
        revision: 0,
        ...diffRows(
          [row],
          [
            {
              ...row,
              data: {
                ...row.data,
                resolved: {
                  fingerprint: input.expectedFingerprint,
                  transactionId: input.command.transactionId,
                  decidedAt: new Date().toISOString(),
                },
              },
            },
          ],
        ),
      },
    ]);
    const stamped = stampChangeSet(changeSet, result.revision, this.rows);
    this.rows = applyChangeSet(this.rows, stamped);
    const operation = this.operations.get(changeSet.operationId);
    if (operation) operation.changeSet = stamped;
    return { ...result, changeSet: stamped };
  }

  /** A change made elsewhere: the partner, or another tab or device. */
  act(actorId: string, command: LedgerCommand): ChangeSet {
    this.run(actorId, command, this.revision);
    return this.operations.get(command.id)!.changeSet;
  }

  execute(actorId: string, input: ExecuteInput): ExecuteResult {
    this.executed.push({ actorId, input });
    return this.run(actorId, input.command, input.baseRevision);
  }

  // The server's executeCommand (src/server/services/household.ts).
  private run(
    actorId: string,
    submitted: LedgerCommand,
    baseRevision: number,
  ): ExecuteResult {
    const parsed = ledgerCommandSchema.safeParse(submitted);
    // As tRPC turns away input that doesn't match budget.execute's schema.
    if (!parsed.success)
      throw new TRPCError({ code: "BAD_REQUEST", cause: parsed.error });
    const command = parsed.data;
    const budget = this.book().budgets[actorId];
    if (this.withoutBudget.has(actorId) || !budget)
      throw new SyncError("rejected", "Create your personal budget first.");
    const hash = canonicalJson(submitted);
    // A retry finds the household moved on, by the operation itself.
    const stale = baseRevision !== this.revision;
    const previous = this.operations.get(command.id);
    if (stale && previous) return this.earlier(previous, actorId, hash);
    if (baseRevision > this.revision)
      throw new SyncError(
        "conflict",
        "Your budget changed. Refresh before saving.",
        this.revision,
      );
    let changeSet: ChangeSet;
    try {
      if (command.type === "revert") {
        const target = this.operations.get(command.targetOperationId);
        if (target?.actorId !== actorId)
          throw new AccountingError("Undo access denied");
        if (!this.keepsChangeSets)
          throw new AccountingError("This is too long ago to undo");
        changeSet = executeRevert(
          this.rows,
          command,
          target.changeSet,
        ).changeSet;
      } else
        changeSet = executeWithChanges(
          this.book(),
          actorId,
          prepareUserCommand(budget, command),
          "user",
          submitted,
        ).changeSet;
    } catch (error) {
      if (!(error instanceof AccountingError) && !isZodError(error))
        throw error;
      throw new SyncError(
        command.type === "revert" ? "revertRefused" : "rejected",
        error instanceof AccountingError
          ? error.message
          : "Check the entered values.",
        this.revision,
      );
    }
    if (stale && !changesOnlyBudgetOf(changeSet, actorId))
      throw new SyncError(
        "conflict",
        "Your partner changed this budget at the same time. Review it and try again.",
        this.revision,
      );
    // The operation id is already recorded, so the write is refused.
    if (previous) return this.earlier(previous, actorId, hash);
    const written = this.commit(actorId, hash, changeSet);
    return {
      revision: written.revision,
      changeSet: changeSetVisibleTo(written.changeSet, actorId),
      rebased: written.revision !== baseRevision + 1,
    };
  }

  // The answer to an operation id already recorded.
  private earlier(
    previous: Operation,
    actorId: string,
    hash: string,
  ): ExecuteResult {
    if (previous.actorId !== actorId || previous.hash !== hash)
      throw new SyncError(
        "rejected",
        "This operation ID has already been used with different details.",
        previous.revision,
      );
    return {
      revision: previous.revision,
      changeSet: this.keepsChangeSets
        ? changeSetVisibleTo(previous.changeSet, actorId)
        : null,
      rebased: false,
    };
  }

  // Like the server, a pull's later pages read the rows as they are now,
  // leaving out rows changed after the pull's revision: those come with
  // the next pull. The cursor is the pull's revision and starting point,
  // and the last row sent, by table and id.
  pull(viewerId: string, input: PullInput): PullResult {
    this.pulls.push({ viewerId, input });
    this.onPull?.(input);
    if (clientFormat(input.clientBuild) < this.minimumFormat)
      throw new SyncError(
        "staleClient",
        "Reload Caishen to get the latest version.",
      );
    if (this.withoutBudget.has(viewerId))
      throw new SyncError("noBudget", "Create your personal budget first.");
    const cursor = input.cursor?.split("\n");
    const reset =
      !cursor &&
      input.since !== null &&
      (input.since > this.revision || input.since < this.oldestDelta);
    const revision = cursor ? Number(cursor[0]) : this.revision;
    const since = cursor
      ? cursor[1] === ""
        ? null
        : Number(cursor[1])
      : reset
        ? null
        : input.since;
    const after = cursor?.[2];
    const key = (row: { table: string; id: string }) =>
      `${row.table} ${row.id}`;
    const changed = rowsIn(this.rows)
      .filter((row) => row.revision <= revision)
      .filter((row) => rowVisibleTo(row, viewerId))
      .filter((row) => (since === null ? !row.deleted : row.revision > since))
      .filter((row) => after === undefined || key(row) > after)
      .sort((a, b) => (key(a) < key(b) ? -1 : 1));
    const rows = changed.slice(0, this.pageSize);
    return {
      revision,
      rows,
      ...(cursor && revision === this.revision
        ? { atCurrentRevision: true }
        : {}),
      nextCursor:
        rows.length < changed.length
          ? `${revision}\n${since ?? ""}\n${key(rows.at(-1)!)}`
          : undefined,
      reset,
      confirmedOperationIds:
        cursor || since === null
          ? []
          : [...this.operations]
              .filter(
                ([, op]) =>
                  op.actorId === viewerId &&
                  op.revision <= revision &&
                  op.revision > since,
              )
              .map(([id]) => id),
    };
  }

  private commit(actorId: string, hash: string, changeSet: ChangeSet) {
    const stamped = stampChangeSet(changeSet, this.revision + 1, this.rows);
    this.revision++;
    this.rows = applyChangeSet(this.rows, stamped);
    this.operations.set(changeSet.operationId, {
      actorId,
      hash,
      revision: this.revision,
      changeSet: stamped,
    });
    return { revision: this.revision, changeSet: stamped };
  }
}

const isZodError = (error: unknown) =>
  error instanceof Error && error.name === "ZodError";

type Delivery = { release: () => void };

/**
 * One browser's connection to the fake server. Answers can be held back
 * and released in any order, and a request can fail before or after the
 * server applied it.
 */
export class FakeConnection implements SyncTransport {
  holding = false;
  readonly held: Delivery[] = [];
  private failures: {
    kind: "execute" | "pull";
    applied: boolean;
    error: Error;
  }[] = [];

  constructor(
    readonly server: FakeServer,
    readonly viewerId: string,
  ) {}

  /**
   * The next request of this kind fails with `error`; `applied` means the
   * server ran it first.
   */
  failNext(
    kind: "execute" | "pull",
    applied = false,
    error: Error = new TypeError("Failed to fetch"),
  ) {
    this.failures.push({ kind, applied, error });
  }

  releaseAll() {
    for (const delivery of this.held.splice(0)) delivery.release();
  }

  execute = (input: ExecuteInput) =>
    this.deliver("execute", () =>
      this.server.execute(this.viewerId, structuredClone(input)),
    );

  pull = (input: PullInput) =>
    this.deliver("pull", () => this.server.pull(this.viewerId, input));

  private deliver<T>(kind: "execute" | "pull", answer: () => T): Promise<T> {
    const index = this.failures.findIndex((failure) => failure.kind === kind);
    const failure = index >= 0 ? this.failures.splice(index, 1)[0] : undefined;
    if (failure && !failure.applied) return Promise.reject(failure.error);
    // The server answers when the request arrives, whenever the browser
    // hears back.
    let result: { value: T } | { error: unknown };
    try {
      result = { value: answer() };
    } catch (error) {
      result = { error };
    }
    if (failure) return Promise.reject(failure.error);
    const settle = (
      resolve: (value: T) => void,
      reject: (e: unknown) => void,
    ) => ("value" in result ? resolve(result.value) : reject(result.error));
    if (!this.holding) return new Promise(settle);
    return new Promise((resolve, reject) =>
      this.held.push({
        release: () => settle(resolve, reject),
      }),
    );
  }
}

/** Alex and Jordan's household, with a few accounts, categories, and spending. */
export function household(): Book {
  let book = addMember(
    createBook("alex", "Alex", "2026-09"),
    "jordan",
    "Jordan",
    "2026-09",
  );
  let sequence = 0;
  const run = (actorId: string, command: CommandInput) => {
    book = execute(book, actorId, {
      ...command,
      id: `setup-${++sequence}`,
    });
  };
  for (const actorId of ["alex", "jordan"]) {
    run(actorId, {
      type: "account.add",
      accountId: "checking",
      name: "Checking",
      kind: "cash",
      openingBalance: 500_000,
    });
    for (const name of ["Rent", "Food", "Dining"])
      run(actorId, {
        type: "category.add",
        categoryId: name.toLowerCase(),
        name,
      });
  }
  run("alex", {
    type: "transaction.upsert",
    transactionId: "cafe",
    accountId: "checking",
    date: "2026-10-03",
    amount: -2_500,
    payee: "Cafe",
    categoryId: "food",
  });
  return book;
}

export const month = "2026-10";

export const assign = (
  id: string,
  categoryId: string,
  amount: number,
): Command => ({
  type: "assign",
  id,
  categoryId,
  month,
  amount,
});

/** What the server holds, as Alex's browser should show it. */
export function serverMonth(server: FakeServer) {
  const ledger = rowsToPersonalLedger(rowsIn(server.rows), "alex");
  return projectBook(ledger, "alex", month, month);
}
