"use client";

import { ArrowRightIcon, CircleAlertIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { newId } from "~/components/budget/format";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { DateField } from "~/components/ui/date-field";
import { Dialog, DialogHeader } from "~/components/ui/dialog";
import { Field, FormError } from "~/components/ui/field";
import { SearchListChoices } from "~/components/ui/search-list";
import { usePortalContainer } from "~/components/ui/surface";
import { Tag } from "~/components/ui/tag";
import { screenHref } from "~/components/workspace/routes";
import type { Command } from "~/domain/engine";
import { READY_TO_ASSIGN } from "~/domain/transfers";
import {
  money,
  shortDay,
  type Account,
  type ShellData,
  type Transaction,
} from "./model";
import { ShellDataProvider, useShellData } from "./shell-data";
import styles from "./account-status.module.css";

export type AccountStatusCommand = Extract<Command, { type: "account.status" }>;
export type InactiveStatus = NonNullable<Account["inactive"]>;
type Status = AccountStatusCommand["status"];

// What the budget says about an account's change of status. Every figure is
// this month's, whatever month the plan shows.
export type AccountStatusActions = {
  // Ready to Assign now, and the account's whole balance, every month of it.
  current: (accountId: string) => { readyToAssign: number; balance: number };
  // This month as the change would leave it: Ready to Assign, and what its
  // card payment category would still hold. Or why the change can't apply.
  preview: (
    command: AccountStatusCommand,
  ) =>
    | { ok: true; readyToAssign: number; paymentLeft: number }
    | { ok: false; message: string };
  // Recorded entries that keep the account from the status, and why.
  blockers: (
    accountId: string,
    status: InactiveStatus,
  ) => { transactionId: string; reason: string }[];
  // Sends the change with a summary for its confirmation. Returns why it
  // can't be sent right now, or null once it's on its way.
  change: (command: AccountStatusCommand, summary: string) => string | null;
  // Called with a cleanup while a dialog is open, so the shell holds its
  // undo shortcut until it closes.
  holdOpen: () => () => void;
};

// The shell's way to ask for a change: one dialog opens over everything,
// from the sidebar's menu or a register's Restore.
export type AccountStatusContext = AccountStatusActions & {
  request: (accountId: string, status: Status) => void;
};

const Context = createContext<AccountStatusContext | null>(null);

export const AccountStatusProvider = Context.Provider;

export function useAccountStatus() {
  const value = useContext(Context);
  if (!value)
    throw new Error("useAccountStatus needs an AccountStatusProvider.");
  return value;
}

export const statusLabel: Record<InactiveStatus, string> = {
  archived: "Archived",
  excluded: "Excluded",
};

const isDay = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value
  );
};
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// Where a transaction opens in its register, selected, in its own month.
function transactionHref(transaction: Transaction) {
  const search = new URLSearchParams({
    transaction: transaction.id,
    month: transaction.date.slice(0, 7),
  });
  return `${screenHref({ type: "register", accountId: transaction.accountId })}?${search}`;
}

export type AccountStatusRequest = { accountId: string; status: Status };
type Request = AccountStatusRequest;

// What the dialog shows: the request, and the budget as it stood while the
// dialog was open. It stops following the budget as the dialog closes, so
// the change it just made doesn't redraw it on the way out.
type Frame = {
  request: Request;
  status: Status;
  data: ShellData;
  context: AccountStatusContext;
};

export function AccountStatusDialog({
  request,
  onClose,
  onNavigate,
}: {
  request: Request | null;
  onClose: () => void;
  onNavigate: (href: string) => void;
}) {
  const data = useShellData();
  const context = useAccountStatus();
  const root = usePortalContainer();
  const { holdOpen } = context;
  // An account that's gone, as when another device removed it, closes it.
  const open =
    request !== null &&
    data.accounts.some((item) => item.id === request.accountId);
  useEffect(() => (open ? holdOpen() : undefined), [open, holdOpen]);
  const [frame, setFrame] = useState<Frame | null>(null);
  if (
    request &&
    (frame?.request !== request ||
      frame.data !== data ||
      frame.context !== context)
  )
    setFrame({
      request,
      status: frame?.request === request ? frame.status : request.status,
      data,
      context,
    });
  // Where focus lands as the dialog closes, tried in order. The account's
  // row moves between the sidebar's groups, so what opened the dialog may be
  // gone; with nothing to try, focus returns to it.
  const focusNext = useRef<string[]>([]);
  if (!frame) return null;
  const account = frame.data.accounts.find(
    (item) => item.id === frame.request.accountId,
  );
  const close = (focus: string[] = []) => {
    focusNext.current = focus;
    onClose();
  };
  const accountRow = `[data-account="${CSS.escape(frame.request.accountId)}"]`;
  return (
    <Dialog
      label={
        !account
          ? "Account"
          : frame.status === "active"
            ? `Restore ${account.name}`
            : frame.status === "archived"
              ? `Archive ${account.name}`
              : `Exclude ${account.name} from your budget`
      }
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      size={frame.status === "active" ? "default" : "wide"}
      autoFocus={frame.status === "active"}
      returnFocus={() => {
        const reachable = (selector: string) =>
          [...(root?.querySelectorAll<HTMLElement>(selector) ?? [])].find(
            (element) => !element.closest("[inert]"),
          );
        for (const selector of focusNext.current) {
          const found = reachable(selector);
          if (found) return found;
        }
        return null;
      }}
    >
      {account && (
        <ShellDataProvider value={frame.data}>
          <Context.Provider value={frame.context}>
            {frame.status === "active" ? (
              <RestoreForm
                key={account.id}
                account={account}
                onCancel={() => close()}
                onDone={() => close([accountRow, "#app-content"])}
              />
            ) : (
              <StatusForm
                key={`${account.id}:${frame.status}`}
                account={account}
                status={frame.status}
                onCancel={() => close()}
                onDone={() => close([accountRow, "[data-inactive-heading]"])}
                onSwitch={(status) => setFrame({ ...frame, status })}
                onNavigate={(href, transactionId) => {
                  close([
                    `[data-transaction-row="${CSS.escape(transactionId)}"]`,
                  ]);
                  onNavigate(href);
                }}
              />
            )}
          </Context.Provider>
        </ShellDataProvider>
      )}
    </Dialog>
  );
}

function StatusForm({
  account,
  status,
  onCancel,
  onDone,
  onSwitch,
  onNavigate,
}: {
  account: Account;
  status: InactiveStatus;
  onCancel: () => void;
  onDone: () => void;
  onSwitch: (status: InactiveStatus) => void;
  onNavigate: (href: string, transactionId: string) => void;
}) {
  const { transactions, categories, today, month } = useShellData();
  const { current, preview, blockers, change } = useAccountStatus();
  const archiving = status === "archived";
  const paymentCategory = categories.find(
    (item) => item.pays?.type === "card" && item.pays.id === account.id,
  );
  const now = current(account.id);
  const byId = new Map(transactions.map((item) => [item.id, item]));
  // Recorded entries the change can't leave as they are, then, for an
  // archive, bank activity still waiting: in the register, or matched with a
  // card payment until the bank posts it.
  const recordedBlockers = blockers(account.id, status);
  const recorded = new Set(recordedBlockers.map((item) => item.transactionId));
  const blocked = [
    ...recordedBlockers.flatMap(({ transactionId, reason }) => {
      const transaction = byId.get(transactionId);
      return transaction ? [{ transaction, reason }] : [];
    }),
    ...(archiving
      ? transactions
          .filter(
            (item) =>
              item.accountId === account.id &&
              (item.source === "bank" || item.matched) &&
              !recorded.has(item.id),
          )
          .map((transaction) => ({
            transaction,
            reason:
              transaction.status === "pending"
                ? "Pending at the bank"
                : (transaction.reviewReason ?? "Waiting in the register"),
          }))
      : []),
  ];
  blocked.sort((a, b) => b.transaction.date.localeCompare(a.transaction.date));
  const stalePending = blocked.some(
    ({ transaction }) =>
      (transaction.source === "bank" || transaction.matched) &&
      transaction.status === "pending",
  );

  // An archived account keeps its history, so its balance has to end at
  // zero. The adjustment that does it waits for the person to ask.
  const needsAdjustment = archiving && now.balance !== 0;
  // If a sync changes the amount, the previous confirmation no longer applies.
  const [confirmedBalance, setConfirmedBalance] = useState<number | null>(null);
  const adjust = needsAdjustment && confirmedBalance === now.balance;
  const [date, setDate] = useState(today);
  const [adjustmentId] = useState(newId);
  const [move, setMove] = useState(false);
  const [destination, setDestination] = useState<string | null>(null);
  const [error, setError] = useState("");

  const day = isDay(date) ? date : today;
  const adjustment = needsAdjustment && adjust ? -now.balance : 0;
  const base = useMemo<AccountStatusCommand>(
    () => ({
      type: "account.status",
      id: "preview",
      accountId: account.id,
      status,
      date: today,
      ...(adjustment ? { adjustmentId, adjustment, adjustmentDate: day } : {}),
    }),
    [account.id, status, today, day, adjustmentId, adjustment],
  );
  const after = useMemo(
    () => (blocked.length ? null : preview(base)),
    [blocked.length, preview, base],
  );
  const paymentLeft = after?.ok ? after.paymentLeft : 0;
  const moving = move && paymentLeft > 0;
  const to = moving ? destination : null;
  const command = useMemo<AccountStatusCommand>(
    () =>
      to === null
        ? base
        : {
            ...base,
            movePayment: {
              amount: paymentLeft,
              toCategoryId: to === READY_TO_ASSIGN ? null : to,
            },
          },
    [base, paymentLeft, to],
  );
  const final = useMemo(
    () => (command === base ? after : preview(command)),
    [command, base, after, preview],
  );

  // Says everything the button does: "Adjust, move and archive".
  const steps = [
    needsAdjustment ? "adjust" : null,
    to !== null ? "move" : null,
  ].filter((step) => step !== null);
  const confirm = steps.length
    ? sentence(`${steps.join(", ")} and ${archiving ? "archive" : "exclude"}`)
    : archiving
      ? "Archive account"
      : "Exclude account";

  const submit = () => {
    if (needsAdjustment && !adjust) {
      setError("Adjust the balance to $0.00 to archive it.");
      return;
    }
    if (adjust && !isDay(date)) {
      setError("Enter the adjustment’s date.");
      return;
    }
    if (moving && destination === null) {
      setError("Choose where the payment money goes, or leave it in the plan.");
      return;
    }
    if (!final?.ok) return;
    const reason = change(
      { ...command, id: newId() },
      archiving
        ? `Archived ${account.name}`
        : `Excluded ${account.name} from your budget`,
    );
    if (reason) setError(reason);
    else onDone();
  };

  const link = (transaction: Transaction) => ({
    href: transactionHref(transaction),
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      onNavigate(event.currentTarget.getAttribute("href")!, transaction.id);
    },
  });

  const title = archiving
    ? `Archive ${account.name}?`
    : `Exclude ${account.name} from your budget?`;
  const description = archiving
    ? "The account moves to Inactive accounts. Its history stays in your budget and reports."
    : "Your budget and reports will leave out its balance and all past transactions. You can still view its history under Inactive accounts.";

  if (blocked.length)
    return (
      <div className={styles.form}>
        <DialogHeader title={title} description={description} />
        <div className={styles.body}>
          <div className={styles.section}>
            <p className={styles.lead}>
              {archiving
                ? `Settle ${blocked.length === 1 ? "this transaction" : `these ${blocked.length} transactions`} first. An archived account can’t clear or post anything.`
                : `${blocked.length === 1 ? "This transaction moves" : `These ${blocked.length} transactions move`} money with another account or person, so excluding would change their history too.`}
            </p>
            <ul className={styles.entries} aria-label="Transactions to resolve">
              {blocked.map(({ transaction, reason }) => (
                <li key={transaction.id}>
                  <a className={styles.entry} {...link(transaction)}>
                    <span className={styles.entryDate}>
                      {shortDay(transaction.date)}
                    </span>
                    <span className={styles.entryText}>
                      <span className={styles.entryPayee}>
                        {transaction.payee}
                      </span>
                      {reason !== transaction.payee && (
                        <span className={styles.entryReason}>{reason}</span>
                      )}
                    </span>
                    <span
                      className={styles.entryAmount}
                      data-negative={transaction.amount < 0 || undefined}
                    >
                      {money(transaction.amount)}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
            <p className={styles.note}>
              {archiving
                ? stalePending
                  ? "Open one to review it. Bank activity that stays pending and never posts can be rejected from the register."
                  : "Open one to review it in the register."
                : "Archive the account to keep these transactions in your budget and reports."}
            </p>
          </div>
        </div>
        <div className={styles.footer}>
          {archiving ? (
            <Button onClick={onCancel}>Close</Button>
          ) : (
            <>
              <Button onClick={onCancel}>Cancel</Button>
              <Button variant="primary" onClick={() => onSwitch("archived")}>
                Archive instead
              </Button>
            </>
          )}
        </div>
      </div>
    );

  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogHeader title={title} description={description} />
      <div className={styles.body}>
        {needsAdjustment && (
          <div className={styles.section}>
            <p className={styles.lead}>
              Caishen shows{" "}
              <span className={styles.figure}>{money(now.balance)}</span>. Only
              adjust it if the account closed with a zero balance.
            </p>
            <label className={styles.check}>
              <Checkbox
                checked={adjust}
                onCheckedChange={(value) => {
                  setConfirmedBalance(value === true ? now.balance : null);
                  setError("");
                }}
              />
              <span>
                I’ve confirmed the final balance is $0.00. Record a{" "}
                <span className={styles.figure}>
                  {money(-now.balance, true)}
                </span>{" "}
                adjustment.
              </span>
            </label>
            {adjust && (
              <div className={styles.indented}>
                <Field label="Adjustment date">
                  <DateField
                    value={date}
                    max={today}
                    today={today}
                    onChange={(value) => {
                      setDate(value);
                      setError("");
                    }}
                  />
                </Field>
              </div>
            )}
          </div>
        )}
        {paymentLeft > 0 && (
          <div className={styles.section}>
            <label className={styles.check}>
              <Checkbox
                checked={move}
                onCheckedChange={(value) => {
                  setMove(value === true);
                  setError("");
                }}
              />
              <span>
                Move <span className={styles.figure}>{money(paymentLeft)}</span>{" "}
                set aside for payments
              </span>
            </label>
            {move ? (
              <div className={styles.destinations}>
                <Destinations
                  accountId={account.id}
                  value={destination}
                  onChange={(value) => {
                    setDestination(value);
                    setError("");
                  }}
                />
              </div>
            ) : (
              <p className={`${styles.note} ${styles.indentedNote}`}>
                The money stays in{" "}
                {paymentCategory?.name ?? "the payment category"} until you move
                it in Plan.
              </p>
            )}
          </div>
        )}
        {paymentCategory?.rule && (
          <p className={styles.note}>
            The payment target pauses until you restore this card.
          </p>
        )}
        {adjust && !isDay(date) && (
          <FormError>Enter a valid adjustment date.</FormError>
        )}
        {(!needsAdjustment || (adjust && isDay(date))) && (
          <Impact
            before={now.readyToAssign}
            after={final}
            month={month.current}
          />
        )}
        {account.connection && (
          <p className={styles.note}>
            Caishen will stop importing this account’s activity from{" "}
            {account.connection.institution}. Your other accounts there keep
            updating.
          </p>
        )}
        {error && <FormError>{error}</FormError>}
      </div>
      <div className={styles.footer}>
        <Button onClick={onCancel}>Cancel</Button>
        <Button
          variant="primary"
          type="submit"
          disabled={
            !final?.ok ||
            (needsAdjustment && (!adjust || !isDay(date))) ||
            (moving && destination === null)
          }
        >
          {confirm}
        </Button>
      </div>
    </form>
  );
}

// Ready to Assign for this month, before and after. A change that leaves
// less than nothing says so; covering it is the person's to do.
function Impact({
  before,
  after,
  month,
}: {
  before: number;
  after: ReturnType<AccountStatusActions["preview"]> | null;
  month: string;
}) {
  const monthLabel = new Date(`${month}-15T12:00:00`).toLocaleDateString(
    "en-US",
    { month: "long" },
  );
  if (after && !after.ok) return <FormError>{after.message}</FormError>;
  const next = after?.readyToAssign ?? before;
  return (
    <div className={styles.section}>
      <div className={styles.impact}>
        <span className={styles.impactLabel}>
          Ready to Assign in {monthLabel}
        </span>
        <span className={styles.impactFigures}>
          {next !== before && (
            <>
              <span
                className={styles.before}
                data-negative={before < 0 || undefined}
              >
                {money(before)}
              </span>
              <ArrowRightIcon size={13} role="img" aria-label="becomes" />
            </>
          )}
          <span className={styles.after} data-negative={next < 0 || undefined}>
            {money(next)}
          </span>
        </span>
      </div>
      {/* Always a line, so the form keeps its height as choices change. */}
      <p className={styles.note}>
        {next < 0
          ? `You’ve assigned ${money(-next)} more than you have. Move money out of categories to cover the shortfall.`
          : next > before
            ? `Adds ${money(next - before)} to Ready to Assign.`
            : next < before
              ? `Takes ${money(before - next)} from Ready to Assign.`
              : "Ready to Assign doesn’t change."}
      </p>
    </div>
  );
}

// Where a card's leftover payment money goes: Ready to Assign or a
// category, picked by name.
function Destinations({
  accountId,
  value,
  onChange,
}: {
  accountId: string;
  value: string | null;
  onChange: (value: string) => void;
}) {
  const { categories, accounts } = useShellData();
  const paused = new Set(
    accounts.filter((item) => item.inactive).map((item) => item.id),
  );
  const options = [
    { value: READY_TO_ASSIGN, label: "Ready to Assign" },
    ...categories
      .filter(
        (item) =>
          item.pays?.type !== "card" ||
          (item.pays.id !== accountId && !paused.has(item.pays.id)),
      )
      .map((item) => ({ value: item.id, label: item.name })),
  ];
  return (
    <SearchListChoices
      label="Move it to"
      placeholder="Find a category"
      options={options}
      choices={[{ value: "move", label: "Move here" }]}
      choice={(row) =>
        row.kind === "option"
          ? {
              name: `Move to ${row.option.label}`,
              pressed: row.option.value === value,
            }
          : null
      }
      onChoose={(row) => {
        if (row.kind === "option") onChange(row.option.value);
        return null;
      }}
    />
  );
}

// An inactive account's register header: what it is now, and the way back.
export function InactiveAccountSummary({ account }: { account: Account }) {
  const { request } = useAccountStatus();
  const status = account.inactive!;
  return (
    <div className={styles.summary}>
      <Tag>{statusLabel[status]}</Tag>
      <p className={styles.summaryText}>
        {status === "archived"
          ? "Its history stays in your budget and reports. Nothing new comes in."
          : "Left out of your budget and reports. Its history shows only here."}
      </p>
      <div className={styles.summaryActions}>
        <Button size="sm" onClick={() => request(account.id, "active")}>
          Restore
        </Button>
      </div>
    </div>
  );
}

function RestoreForm({
  account,
  onCancel,
  onDone,
}: {
  account: Account;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { today, month } = useShellData();
  const { current, preview, change } = useAccountStatus();
  const [error, setError] = useState("");
  const word = account.inactive === "excluded" ? "excluded" : "archived";
  const command = useMemo<AccountStatusCommand>(
    () => ({
      type: "account.status",
      id: "preview",
      accountId: account.id,
      status: "active",
      date: today,
    }),
    [account.id, today],
  );
  const after = useMemo(() => preview(command), [command, preview]);
  const connection = account.connection;
  return (
    <form
      className={styles.restore}
      onSubmit={(event) => {
        event.preventDefault();
        if (!after.ok) return;
        const reason = change(
          { ...command, id: newId() },
          `Restored ${account.name}`,
        );
        if (reason) setError(reason);
        else onDone();
      }}
    >
      <DialogHeader
        title={`Restore ${account.name}?`}
        description={
          word === "archived"
            ? "It returns to your sidebar and takes new transactions again."
            : "Its balance and past transactions count in your budget and reports again."
        }
      />
      <Impact
        before={current(account.id).readyToAssign}
        after={after}
        month={month.current}
      />
      <p className={styles.alert}>
        <CircleAlertIcon size={14} aria-hidden />
        {connection
          ? !connection.live || connection.needsAttention
            ? `Check whether ${connection.institution} still shares this account. Add missing transactions by hand, then reconcile the balance.`
            : `Imports from ${connection.institution} resume. Some transactions may be missing, so reconcile the balance after restoring.`
          : `Add anything you spent or received while it was ${word}, then reconcile it.`}
      </p>
      {error && <FormError>{error}</FormError>}
      <div className={styles.footer}>
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={!after.ok}>
          Restore account
        </Button>
      </div>
    </form>
  );
}
