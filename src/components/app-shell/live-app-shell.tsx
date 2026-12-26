"use client";

import { SignIn as ClerkSignIn, useClerk } from "@clerk/nextjs";
import { LogInIcon, RotateCwIcon, WrenchIcon } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  rememberedFaces,
  rememberFaces,
} from "~/components/auth/remembered-user";
import { useSessionUser } from "~/components/auth/session-user";
import { currentMonth, monthName, newId } from "~/components/budget/format";
import { Button } from "~/components/ui/button";
import { Toast, ToastRegion } from "~/components/ui/toast";
import {
  openBudgetClient,
  type BudgetClient,
} from "~/components/sync/budget-client";
import type {
  BudgetSnapshot,
  RunResult,
  Settled,
} from "~/components/sync/budget-store";
import {
  importRowId,
  importReviewCommand,
  type BankImport,
} from "~/components/transactions/import-draft";
import { transactionActions } from "~/components/transactions/transaction-actions";
import {
  BudgetClientProvider,
  useBudgetMonth,
  useBudgetSelector,
} from "~/components/sync/hooks";
import { documentBudget } from "~/components/sync/startup";
import {
  browserOverviewInput,
  clientBuild,
  serverOperation,
  trpcTransport,
  type RenewSession,
} from "~/components/sync/trpc-transport";
import {
  MAINTENANCE_DETAIL,
  MAINTENANCE_TITLE,
} from "~/components/workspace/maintenance";
import type { Command } from "~/domain/engine";
import { rejectImportChange } from "~/domain/bank-import-rejection";
import { classifyRegisterEntry } from "~/domain/register-entry";
import { sameJson } from "~/domain/rows";
import { api, type RouterOutputs } from "~/trpc/react";
import { serverRevisions } from "~/trpc/links";
import { AppShell, type CategoryAdder } from "./app-shell";
import {
  screenAt,
  settingsReturnHref,
  SHELL_PATH,
  showsEveryMonth,
} from "~/components/workspace/routes";
import { AssignMoneyProvider, type AssignMoney } from "./assigned";
import { dropLaunchCache, useLaunchCache } from "./launch-cache";
import type { ServerRunner } from "~/components/banks/bank-account-setup";
import {
  BankConnectionsProvider,
  BankDialog,
  useBankConnections,
} from "./banks";
import { toShellData } from "./model";
import type { MoveMoney } from "./move-money";
import { useSavedSettings } from "./settings";
import { ShellSkeleton } from "./shell-skeleton";
import type { TargetEditing } from "./target-editor";
import type { TransactionSaver } from "./transaction-entry";
import styles from "./shell.module.css";
import {
  approveCommand,
  TransactionReviewProvider,
  type TransactionReview,
} from "./transaction-review";
import { useHistoryShortcuts } from "./use-history-shortcuts";
import { BudgetLoadError } from "~/components/entry/load-error";

type Overview = RouterOutputs["budget"]["overview"];

// The signed-in budget, kept in this browser by the budget client (ADR 0006):
// stored rows show at once, every change applies on screen as it's made and
// saves in the background, and undo covers this browser load. Moving money,
// editing Assigned, adding category groups and categories, editing targets,
// reviewing and editing transactions, reconciling accounts, and connecting
// banks use the same command path.
export function LiveAppShell({
  signedInAtLaunch = false,
}: {
  signedInAtLaunch?: boolean;
}) {
  const pathname = usePathname() ?? SHELL_PATH;
  useLaunchCache();
  const searchParams = useSearchParams();
  const search = new URLSearchParams(searchParams?.toString());
  const returnSearch = new URLSearchParams(
    settingsReturnHref(search).split("?")[1],
  );
  const requestedMonth = search.get("month") ?? returnSearch.get("month");
  // The address keeps the plan's month on a register, which
  // shows today's, so leaving it returns to that month.
  const month =
    !showsEveryMonth(screenAt(pathname)) &&
    requestedMonth &&
    /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth)
      ? requestedMonth
      : currentMonth();
  const setMonth = useCallback((next: string) => {
    const address = new URL(window.location.href);
    address.searchParams.set("month", next);
    window.history.replaceState(
      null,
      "",
      `${address.pathname}${address.search}`,
    );
  }, []);
  return (
    <BudgetSession
      month={month}
      onMonthChange={setMonth}
      signedInAtLaunch={signedInAtLaunch}
    />
  );
}

// Route and filter updates reach AppShell without rerendering the budget session.
const BudgetSession = memo(function BudgetSession({
  month,
  onMonthChange,
  signedInAtLaunch,
}: {
  month: string;
  onMonthChange: (month: string) => void;
  signedInAtLaunch: boolean;
}) {
  // The request can authorize a skeleton. Only the confirmed browser
  // account can display saved rows.
  const { userId, confirmed } = useSessionUser();
  const settings = useSavedSettings();
  const renewSession = useRenewSession();
  const client = useBudgetClientFor(userId, renewSession);
  const overview = api.budget.overview.useQuery(browserOverviewInput, {
    enabled: Boolean(userId),
    // A budget under maintenance checks back every minute, so the plan
    // returns on its own.
    refetchInterval: (query) =>
      query.state.data?.status === "maintenance" ? 60_000 : false,
  });

  const skeleton = (
    <ShellSkeleton settings={settings} month={monthName(month)} />
  );
  if (!confirmed) return signedInAtLaunch ? skeleton : <SignIn />;
  if (!userId) return <SignIn />;
  // With the stored rows already in memory, the client opened as this
  // render commits shows the plan before the browser paints, so drawing
  // the skeleton first would only delay it.
  if (client?.store.userId !== userId) {
    const startup = documentBudget();
    return startup?.userId === userId && startup.current ? null : skeleton;
  }
  return (
    <BudgetClientProvider client={client}>
      <LiveBudget
        client={client}
        month={month}
        onMonthChange={onMonthChange}
        overview={overview.data}
        overviewError={overview.error?.message}
        skeleton={skeleton}
      />
    </BudgetClientProvider>
  );
});

// Asks Clerk for a fresh session token, which also renews the session
// cookie the API reads. Stays the same function, so the budget client
// isn't reopened.
function useRenewSession(): RenewSession {
  const clerk = useClerk();
  const current = useRef(clerk);
  useEffect(() => {
    current.current = clerk;
  }, [clerk]);
  return useCallback(
    async () =>
      Boolean(await current.current.session?.getToken({ skipCache: true })),
    [],
  );
}

// One budget client per signed-in user, for as long as the shell is open.
// Revisions on any API response tell it when to catch up.
function useBudgetClientFor(
  userId: string | null | undefined,
  renewSession: RenewSession,
) {
  const trpc = api.useUtils().client;
  const [client, setClient] = useState<BudgetClient | null>(null);
  // Before the browser paints, so stored rows show in the first frame.
  useLayoutEffect(() => {
    if (!userId) return;
    const opened = openBudgetClient({
      userId,
      transport: trpcTransport(trpc, renewSession),
      clientBuild,
      startup: documentBudget(),
    });
    const stop = serverRevisions.subscribe((hint) => opened.signal.emit(hint));
    setClient(opened);
    return () => {
      stop();
      opened.dispose();
      setClient(null);
    };
  }, [userId, trpc, renewSession]);
  return client;
}

const whole = (snapshot: BudgetSnapshot) => snapshot;

function LiveBudget({
  client,
  month,
  onMonthChange,
  overview,
  overviewError,
  skeleton,
}: {
  client: BudgetClient;
  month: string;
  onMonthChange: (month: string) => void;
  overview?: Overview;
  overviewError?: string;
  skeleton: ReactNode;
}) {
  const snapshot = useBudgetSelector(whole);
  const [retrying, setRetrying] = useState(false);
  // Bank connections, their inbox, and Reflect's spending are read beside
  // the rows; they follow the budget's revision.
  const utils = api.useUtils();
  const shown = useRef(snapshot.revision);
  const refreshForRevision = useCallback(
    (revision: number | null) => {
      const previous = shown.current;
      shown.current = revision;
      // The first revision is what they were read at.
      if (previous !== null && previous !== revision)
        void utils.budget.invalidate();
    },
    [utils],
  );
  useEffect(() => {
    refreshForRevision(snapshot.revision);
  }, [snapshot.revision, refreshForRevision]);

  const refreshAfterSave = (result: Settled) => {
    if (!result.ok) return;
    // The store settles a save just before applying its rows. Share the
    // revision refresh when they arrive together, but still refresh the
    // inbox for a late answer or one that needs a separate pull.
    const before = client.store.confirmedRevision;
    const advancing =
      before !== null && before === shown.current && result.revision > before;
    queueMicrotask(() => {
      if (advancing && client.store.confirmedRevision === result.revision)
        refreshForRevision(result.revision);
      else void utils.budget.overview.invalidate();
    });
  };

  // A build the server refuses must not be the one this device opens next.
  useEffect(() => {
    if (snapshot.staleClient) void dropLaunchCache();
  }, [snapshot.staleClient]);

  // Pending edits live only in this tab, even when the sign-in prompt
  // has replaced the workspace. Warn before following its link, too.
  const unsaved = snapshot.pending.length > 0;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  // Clerk still sees an active session here. Mounting its form would
  // redirect back to the same refused account and could discard edits.
  if (snapshot.signedOut)
    return (
      <Status icon={<LogInIcon size={18} />}>
        <strong>Your session can’t access this budget.</strong>
        <a
          className={styles.signIn}
          href={`/sign-in?redirect_url=${SHELL_PATH}`}
        >
          Sign in
        </a>
      </Status>
    );
  if (overview?.status === "maintenance")
    return (
      <Status icon={<WrenchIcon size={18} />}>
        <strong>{MAINTENANCE_TITLE}</strong>
        {MAINTENANCE_DETAIL}
      </Status>
    );
  if (snapshot.staleClient && snapshot.status !== "ready")
    return (
      <Status icon={<RotateCwIcon size={18} />}>
        <strong>Caishen has been updated.</strong>
        <a href={window.location.href}>Reload</a> to keep using your budget.
      </Status>
    );
  if (
    overview?.status === "new" ||
    (snapshot.status === "empty" && overview?.status !== "ready")
  )
    return <StartOnboarding>{skeleton}</StartOnboarding>;
  if (snapshot.status !== "ready") {
    if (retrying) return skeleton;
    if (snapshot.refreshFailed || (overviewError && !overview))
      return (
        <BudgetLoadError
          error={overviewError}
          onRetry={() => {
            setRetrying(true);
            void Promise.all([
              client.refresh(),
              utils.budget.overview.invalidate(),
            ]).finally(() => setRetrying(false));
          }}
        />
      );
    return skeleton;
  }
  return (
    <LiveWorkspace
      client={client}
      snapshot={snapshot}
      refreshAfterSave={refreshAfterSave}
      month={month}
      onMonthChange={onMonthChange}
      overview={overview}
    />
  );
}

function StartOnboarding({ children }: { children: ReactNode }) {
  const router = useRouter();
  // Setup stays on its own page so the first saved budget cannot replace it.
  useEffect(() => router.replace("/welcome"), [router]);
  return children;
}

type Notice = {
  id: string;
  tone: "neutral" | "attention";
  message: string;
  // The change this toast confirms, while it offers to undo it.
  actionId?: string;
};

const noImports: Overview["imports"] = [];
const noConnections: Overview["connections"] = [];
const noServices: Overview["services"] = [];

function LiveWorkspace({
  client,
  snapshot,
  refreshAfterSave,
  month,
  onMonthChange,
  overview,
}: {
  client: BudgetClient;
  snapshot: BudgetSnapshot;
  refreshAfterSave: (result: Settled) => void;
  month: string;
  onMonthChange: (month: string) => void;
  overview?: Overview;
}) {
  const view = useBudgetMonth(month)!;
  const utils = api.useUtils();
  const trpc = utils.client;
  const renewSession = useRenewSession();
  const services = overview?.services ?? noServices;
  const connections = overview?.connections ?? noConnections;
  const seenImports = useRef(
    new Map<string, { item: BankImport; record: unknown }>(),
  );
  const [importPreviews, setImportPreviews] = useState<
    ReadonlyMap<string, { fingerprint: string; transactionId: string }>
  >(new Map());
  const allImports = overview?.imports ?? noImports;
  const imports = useMemo(() => {
    const candidates = new Map(
      allImports.map((item) => [importRowId(item), item]),
    );
    for (const item of allImports) {
      const state = snapshot.importState(item.connectionId, item.logicalId);
      const previous = seenImports.current.get(importRowId(item));
      if (previous?.item.fingerprint !== item.fingerprint)
        seenImports.current.set(importRowId(item), {
          item,
          record: state?.record,
        });
    }
    for (const [id, cached] of seenImports.current) {
      const state = snapshot.importState(
        cached.item.connectionId,
        cached.item.logicalId,
      );
      if (!state || !sameJson(state.record, cached.record)) {
        seenImports.current.delete(id);
        continue;
      }
      if (
        !candidates.has(id) &&
        state.resolvedFingerprint !== cached.item.fingerprint
      )
        candidates.set(id, cached.item);
    }
    return [...candidates.values()].filter((item) => {
      if (
        snapshot.importState(item.connectionId, item.logicalId)
          ?.resolvedFingerprint === item.fingerprint
      )
        return false;
      const preview = importPreviews.get(importRowId(item));
      return (
        preview?.fingerprint !== item.fingerprint ||
        !view.budget.transactions.some(
          (transaction) =>
            transaction.id === preview.transactionId && !transaction.removed,
        )
      );
    });
  }, [allImports, importPreviews, snapshot, view.budget.transactions]);
  useEffect(() => {
    setImportPreviews((current) => {
      const next = new Map(
        [...current].filter(([id, preview]) =>
          allImports.some(
            (item) =>
              importRowId(item) === id &&
              item.fingerprint === preview.fingerprint &&
              !item.transactionId,
          ),
        ),
      );
      return next.size === current.size ? current : next;
    });
  }, [allImports]);
  const ready = overview?.status === "ready" ? overview : undefined;
  // Until the overview arrives, the partner as it last named them, so the
  // stored plan opens with the name and photo it will keep.
  const userId = client.store.userId;
  const [remembered] = useState(() => rememberedFaces(userId));
  const partnerFirstName = (ready ?? remembered).partnerFirstName ?? undefined;
  const partnerImageUrl = (ready ?? remembered).partnerImageUrl ?? undefined;
  const known = Boolean(ready);
  useEffect(() => {
    if (known)
      rememberFaces(userId, {
        partnerFirstName: partnerFirstName ?? null,
        partnerImageUrl: partnerImageUrl ?? null,
      });
  }, [known, userId, partnerFirstName, partnerImageUrl]);
  const data = useMemo(
    () =>
      toShellData({
        view,
        connections,
        imports,
        partnerFirstName,
        partnerImageUrl,
      }),
    [view, connections, imports, partnerFirstName, partnerImageUrl],
  );

  const [notice, setNotice] = useState<Notice | null>(null);
  const notify = useCallback(
    (message: string, tone: Notice["tone"] = "neutral", actionId?: string) =>
      setNotice({ id: crypto.randomUUID(), tone, message, actionId }),
    [],
  );
  // Refusals a form shows next to its fields, by operation id.
  const shownInPlace = useRef(new Set<string>());
  // The server refused a change: it's gone from the screen, so say why.
  useEffect(
    () =>
      client.store.onNotice((event) => {
        if (event.kind !== "refused") return;
        if (!shownInPlace.current.delete(event.operationId))
          notify(event.message, "attention");
      }),
    [client, notify],
  );

  // Shows the change at once and confirms it once saved. Returns why the
  // change can't apply here, or null once it's on its way.
  const run = (
    command: Command,
    summary: string,
    settled?: (saved: boolean) => void,
  ) =>
    message(
      client.run(command, {
        summary,
        onSettled: (result) => {
          if (result.ok) notify(summary, "neutral", command.id);
          settled?.(result.ok);
        },
      }),
    );
  // Sends an operation only the server can apply, behind any pending
  // changes. Nothing changes on screen until the server has it. A form that
  // waits for it shows a refusal itself.
  const runOnServer = (
    operationId: string,
    send: Parameters<ServerRunner>[1],
    summary: string,
    options: { inPlace?: boolean } = {},
  ) =>
    new Promise<void>((resolve, reject) => {
      const result = client.runOnServer(
        operationId,
        (baseRevision) =>
          serverOperation(() => send(baseRevision), renewSession),
        {
          summary,
          onSettled: (settled) =>
            settled.ok ? resolve() : reject(new Error(settled.message)),
        },
      );
      if (!result.ok) reject(new Error(result.message));
      else if (options.inPlace) shownInPlace.current.add(operationId);
    });
  const runInForm: ServerRunner = (operationId, send, summary) =>
    runOnServer(operationId, send, summary, { inPlace: true });

  const [openPopovers, setOpenPopovers] = useState(0);
  const holdOpen = useCallback(() => {
    setOpenPopovers((count) => count + 1);
    return () => setOpenPopovers((count) => count - 1);
  }, []);
  const banks = useBankConnections({
    state: { services, connections, view },
    notify,
    holdOpen,
    runOnServer: runInForm,
  });

  const moveMoney: MoveMoney = {
    move: (command, summary) => run(command, summary),
    holdOpen,
  };
  const categoryAdder: CategoryAdder = { send: run, holdOpen };
  const targetEditing: TargetEditing = { save: moveMoney.move, holdOpen };
  const assignMoney: AssignMoney = {
    assign: run,
    alert: (text) => notify(text, "attention"),
    holdOpen,
  };
  const count = (ids: string[]) =>
    `${ids.length} ${ids.length === 1 ? "transaction" : "transactions"}`;
  // Enters pending bank activity as transactions of its own: what's waiting
  // in the register, or what was matched with a recorded card payment.
  const enterImports = (items: BankImport[], review: "enter" | "unmatch") => {
    const actionId = newId();
    const transactions = count(items.map(importRowId));
    // Matched bank activity was never a row, so its payee names nothing
    // the register showed.
    const summary =
      review === "unmatch"
        ? `Unmatched ${transactions}`
        : `Entered ${items.length === 1 ? items[0]!.payee : transactions}`;
    let remaining = items.length;
    const failures: { payee: string; message: string }[] = [];
    const settled = (payee: string, result: Settled) => {
      if (!result.ok) failures.push({ payee, message: result.message });
      if (--remaining !== 0) return;
      if (failures.length)
        notify(
          `Couldn’t ${review} ${failures.map((item) => item.payee).join(", ")}. ${[...new Set(failures.map((item) => item.message))].join(" ")}`,
          "attention",
        );
      else notify(summary, "neutral", actionId);
    };
    for (const item of items) {
      const command = importReviewCommand(view, item);
      const result = previewImport(
        item,
        command,
        summary,
        (result) => {
          if (result.ok) shownInPlace.current.delete(command.id);
          settled(item.payee, result);
        },
        review,
        actionId,
      );
      if (result.ok) shownInPlace.current.add(command.id);
      else
        settled(item.payee, {
          ok: false,
          kind: "local",
          message: result.message,
        });
    }
  };
  const unmatchSelection = (transactionIds: string[]) => {
    const matched = imports.filter((item) =>
      transactionIds.includes(
        classifyRegisterEntry(view.budget, item).payment?.id ?? "",
      ),
    );
    if (!matched.length || matched.length !== transactionIds.length) {
      notify(
        "This selection changed. Select the transactions again.",
        "attention",
      );
      return;
    }
    enterImports(matched, "unmatch");
  };
  const reviewSelection = (
    transactionIds: string[],
    action: "approve" | "enter" | "reject" | "remove",
  ) => {
    if (!transactionIds.length) return;
    const selectedImports = imports.filter((item) =>
      transactionIds.includes(importRowId(item)),
    );
    const recorded = view.budget.transactions.filter((item) =>
      transactionIds.includes(item.id),
    );
    if (
      selectedImports.length + recorded.length !== transactionIds.length ||
      [...selectedImports, ...recorded].some(
        (item) => !transactionActions(view, item)[action],
      )
    ) {
      notify(
        "This selection changed. Select the transactions again.",
        "attention",
      );
      return;
    }
    const recordedIds = recorded.map((item) => item.id);
    if (action === "reject" || action === "remove") {
      const actionId = newId();
      const summary =
        action === "remove"
          ? `Deleted ${count(transactionIds)}`
          : transactionIds.length === 1 && selectedImports[0]
            ? `Rejected ${selectedImports[0].payee}`
            : `Rejected ${count(transactionIds)}`;
      const commands: Command[] =
        action === "remove"
          ? recordedIds.map((transactionId) => ({
              type: "transaction.remove",
              id: newId(),
              transactionId,
            }))
          : recordedIds.length
            ? [
                {
                  type: "transaction.reject",
                  id: newId(),
                  transactionIds: recordedIds,
                },
              ]
            : [];
      let remaining = selectedImports.length + commands.length;
      const failures: { payee: string; message: string }[] = [];
      const settled = (payee: string, result: Settled) => {
        if (!result.ok) failures.push({ payee, message: result.message });
        if (--remaining !== 0) return;
        if (failures.length)
          notify(
            `Couldn’t ${action === "remove" ? "delete" : "reject"} ${failures.map((item) => item.payee).join(", ")}. ${[...new Set(failures.map((item) => item.message))].join(" ")}`,
            "attention",
          );
        else notify(summary, "neutral", actionId);
        void utils.budget.overview.invalidate();
      };
      for (const command of commands) {
        const affected =
          command.type === "transaction.remove"
            ? recorded.find((item) => item.id === command.transactionId)!.payee
            : count(recordedIds);
        const result = client.run(command, {
          summary,
          action: actionId,
          onSettled: (result) => {
            if (result.ok) shownInPlace.current.delete(command.id);
            settled(affected, result);
          },
        });
        if (result.ok) shownInPlace.current.add(command.id);
        else
          settled(affected, {
            ok: false,
            kind: "local",
            message: result.message,
          });
      }
      for (const item of selectedImports) {
        const operationId = newId();
        const decidedAt = new Date().toISOString();
        const result = client.runChange(
          (rows) => ({
            ...rejectImportChange(
              rows,
              client.store.userId,
              item.connectionId,
              item.logicalId,
              item.fingerprint,
              decidedAt,
            ),
            operationId,
          }),
          {
            summary,
            action: actionId,
            send: (expectedRevision) =>
              serverOperation(
                () =>
                  trpc.budget.resolveImport.mutate({
                    connectionId: item.connectionId,
                    logicalId: item.logicalId,
                    expectedFingerprint: item.fingerprint,
                    expectedRevision,
                    operationId,
                    decidedAt,
                    ignore: true,
                  }),
                renewSession,
              ),
            onSettled: (result) => {
              if (result.ok) shownInPlace.current.delete(operationId);
              settled(item.payee, result);
            },
          },
        );
        if (result.ok) shownInPlace.current.add(operationId);
        else
          settled(item.payee, {
            ok: false,
            kind: "local",
            message: result.message,
          });
      }
      return;
    }
    if (action === "enter") {
      enterImports(selectedImports, action);
      return;
    }
    if (recordedIds.length) {
      run(approveCommand(recordedIds), `Marked ${count(recordedIds)} reviewed`);
    }
    for (const item of selectedImports) {
      const command = importReviewCommand(view, item);
      const summary = `Approved ${item.payee}`;
      const result = previewImport(
        item,
        command,
        summary,
        (settled) => {
          if (settled.ok) notify(summary, "neutral", command.id);
        },
        action,
      );
      if (!result.ok) notify(result.message, "attention");
    }
  };
  const review: TransactionReview = {
    approve: (ids) => reviewSelection(ids, "approve"),
    enter: (ids) => reviewSelection(ids, "enter"),
    reject: (ids) => reviewSelection(ids, "reject"),
    remove: (ids) => reviewSelection(ids, "remove"),
    unmatch: unmatchSelection,
  };
  const saveImportedTransaction = async (
    item: (typeof imports)[number],
    command: Command,
    summary: string,
    inPlace = false,
  ) => {
    await new Promise<void>((resolve, reject) => {
      const result = client.run(command, {
        summary,
        send: (expectedRevision) =>
          serverOperation(
            () =>
              trpc.budget.resolveImport.mutate({
                connectionId: item.connectionId,
                logicalId: item.logicalId,
                expectedFingerprint: item.fingerprint,
                expectedRevision,
                command,
              }),
            renewSession,
          ),
        onSettled: (result) =>
          result.ok ? resolve() : reject(new Error(result.message)),
      });
      if (!result.ok) reject(new Error(result.message));
      else if (inPlace) shownInPlace.current.add(command.id);
    });
    await utils.budget.overview.invalidate();
  };
  const previewImport = (
    item: BankImport,
    command: Command,
    summary: string,
    onSettled: (result: Settled) => void,
    review?: "approve" | "enter" | "unmatch",
    action?: string,
  ): RunResult => {
    if (command.type !== "transaction.upsert")
      return { ok: false, message: "This bank operation cannot be previewed." };
    const result = client.run(command, {
      summary,
      action,
      send: (expectedRevision) =>
        serverOperation(
          () =>
            trpc.budget.resolveImport.mutate({
              connectionId: item.connectionId,
              logicalId: item.logicalId,
              expectedFingerprint: item.fingerprint,
              expectedRevision,
              command,
              review,
            }),
          renewSession,
        ),
      onSettled: (settled) => {
        onSettled(settled);
        refreshAfterSave(settled);
      },
    });
    if (result.ok)
      setImportPreviews((current) =>
        new Map(current).set(importRowId(item), {
          fingerprint: item.fingerprint,
          transactionId: command.transactionId,
        }),
      );
    return result;
  };
  const transactionSaver: TransactionSaver = {
    view,
    imports,
    save: (command, summary, refused) =>
      run(command, summary, (saved) => {
        if (!saved) refused?.();
      }),
    saveImport: (item, command, summary, refused) => {
      if (command.type === "transaction.upsert")
        return message(
          previewImport(item, command, summary, (settled) => {
            if (settled.ok) notify(summary, "neutral", command.id);
            else refused?.();
          }),
        );
      saveImportedTransaction(item, command, summary).then(
        () => notify(summary, "neutral", command.id),
        () => refused?.(),
      );
      return null;
    },
    saveSelection: (changes, action, refused) => {
      const queuedIds: string[] = [];
      const failures: { payee: string; message: string }[] = [];
      let remaining = changes.length;
      for (const { rowIds, imported, command, summary } of changes) {
        shownInPlace.current.add(command.id);
        const settled = (result: Settled) => {
          remaining--;
          if (!result.ok) {
            failures.push({
              payee:
                ("payee" in command ? command.payee : undefined) ??
                count(rowIds),
              message: result.message,
            });
            rowIds.forEach(refused);
            notify(
              `Couldn’t ${action} ${failures.map((item) => item.payee).join(", ")}. ${[...new Set(failures.map((item) => item.message))].join(" ")}`,
              "attention",
            );
          } else {
            shownInPlace.current.delete(command.id);
            if (remaining === 0 && !failures.length)
              notify(
                `${action === "share" ? "Shared" : "Categorized"} ${count(queuedIds)}`,
                "neutral",
                command.id,
              );
          }
        };
        const result = imported
          ? previewImport(imported, command, summary, settled)
          : client.run(command, { summary, onSettled: settled });
        if (!result.ok) {
          shownInPlace.current.delete(command.id);
          return { queuedIds, error: result.message };
        }
        queuedIds.push(...rowIds);
      }
      return { queuedIds };
    },
    holdOpen,
    alert: (message) => notify(message, "attention"),
  };

  // Undo and redo cover this browser load. Each is a change of its own,
  // confirmed like any other.
  const travel = (direction: "undo" | "redo") => {
    setNotice(null);
    const result = client[direction](refreshAfterSave);
    if (result && !result.ok) notify(result.message, "attention");
  };
  useHistoryShortcuts({
    disabled: openPopovers > 0,
    available: { undo: snapshot.undo !== null, redo: snapshot.redo !== null },
    change: travel,
  });
  // A confirmation offers Undo while its change is still the latest one
  // this browser can undo.
  const offerUndo =
    notice?.actionId !== undefined &&
    snapshot.undo?.actionId === notice.actionId;

  return (
    <TransactionReviewProvider value={review}>
      <AssignMoneyProvider value={assignMoney}>
        <BankConnectionsProvider value={banks}>
          <AppShell
            data={data}
            onMonthChange={onMonthChange}
            moveMoney={moveMoney}
            categoryAdder={categoryAdder}
            transactionSaver={transactionSaver}
            targetEditing={targetEditing}
            reconciling={{ reconcile: moveMoney.move, holdOpen }}
            renameBudget={(name) =>
              run(
                { type: "settings.update", id: newId(), name },
                `Renamed your budget to ${name}`,
              )
            }
            updatePreferences={(change) =>
              run(
                { type: "settings.update", id: newId(), ...change },
                "Preferences saved",
              )
            }
            overlays={
              <>
                <BankDialog />
                <ToastRegion>
                  <SyncToasts client={client} snapshot={snapshot} />
                  {notice && (
                    <Toast
                      key={notice.id}
                      tone={notice.tone}
                      duration={offerUndo ? 8000 : undefined}
                      onDismiss={() => setNotice(null)}
                      action={
                        offerUndo && (
                          <Button size="sm" onClick={() => travel("undo")}>
                            Undo
                          </Button>
                        )
                      }
                    >
                      {notice.message}
                    </Toast>
                  )}
                </ToastRegion>
              </>
            }
          />
        </BankConnectionsProvider>
      </AssignMoneyProvider>
    </TransactionReviewProvider>
  );
}

// Problems that last as long as their cause, each with what the user can do.
function SyncToasts({
  client,
  snapshot,
}: {
  client: BudgetClient;
  snapshot: BudgetSnapshot;
}) {
  if (snapshot.staleClient)
    return (
      <Toast
        tone="attention"
        action={
          <Button size="sm" onClick={() => window.location.reload()}>
            Reload
          </Button>
        }
      >
        Caishen has been updated. Reload to keep saving your changes.
      </Toast>
    );
  return (
    <>
      {snapshot.savingPaused && (
        <Toast
          tone="attention"
          action={
            <Button size="sm" onClick={client.retrySaving}>
              Try again
            </Button>
          }
        >
          Saving paused. Your changes are kept here and will save when Caishen
          reconnects.
        </Toast>
      )}
      {snapshot.refreshFailed && (
        <Toast
          tone="attention"
          action={
            <Button size="sm" onClick={() => void client.refresh()}>
              Try again
            </Button>
          }
        >
          Your budget couldn’t refresh. What you see may be out of date.
        </Toast>
      )}
    </>
  );
}

function message(result: RunResult): string | null {
  return result.ok ? null : result.message;
}

function subscribeToConnection(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}

function SignInFallback() {
  const offline = useSyncExternalStore(
    subscribeToConnection,
    () => !navigator.onLine,
    () => false,
  );
  return offline ? (
    <a className={styles.signIn} href={SHELL_PATH}>
      Reload when you’re back online
    </a>
  ) : (
    <span role="status">Loading sign-in…</span>
  );
}

export function SignIn() {
  const { theme } = useSavedSettings();
  return (
    <main className={styles.login} data-theme={theme} aria-label="Sign in">
      <ClerkSignIn
        routing="hash"
        fallbackRedirectUrl={SHELL_PATH}
        appearance={{
          elements: {
            card: {
              "@media (max-width: 360px)": {
                paddingInline: "var(--space-card)",
              },
            },
            formFieldInput: {
              fontSize: "1rem",
              minHeight: "var(--size-row-lg)",
            },
            formButtonPrimary: { minHeight: "var(--size-row-lg)" },
            socialButtonsBlockButton: { minHeight: "var(--size-row-lg)" },
          },
        }}
        fallback={<SignInFallback />}
      />
    </main>
  );
}

function Status({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.root} data-theme="dark" data-tint="neutral">
      <div className={styles.empty} role="status">
        {icon}
        <p>{children}</p>
      </div>
    </div>
  );
}
