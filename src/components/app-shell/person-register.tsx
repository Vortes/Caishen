"use client";

import grid from "~/components/ui/register.module.css";

import {
  ArrowDownWideNarrowIcon,
  ArrowUpNarrowWideIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  SearchIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  monthName,
  newId,
  shortMonth,
  today,
} from "~/components/budget/format";
import type { View } from "~/components/budget/types";
import { readAmount, sameAmount } from "~/components/budget/amount";
import { AmountInput } from "~/components/ui/amount-input";
import {
  Menu,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
} from "~/components/ui/menu";
import { Button } from "~/components/ui/button";
import { ActionBar, type Way } from "~/components/ui/action-bar";
import { Field, FormError } from "~/components/ui/field";
import { useCopyText } from "~/components/ui/use-copy-text";
import { Tag } from "~/components/ui/tag";
import { TextInput } from "~/components/ui/text-input";
import { Register } from "~/components/ui/register";
import { Popover } from "~/components/ui/popover";
import { isLinkedPerson } from "~/domain/engine";
import {
  counterpartyLines,
  counterpartyRegisterEntries,
} from "~/domain/counterparty";
import { money, shortDay, type Account } from "./model";
import {
  categorizePurchase,
  confirmSettlement,
  rejectSettlement,
} from "./partner-actions";
import { readShare } from "./share-field";
import { owedSentence } from "./people";
import { RecordRepayment } from "./record-repayment";
import moveStyles from "./move-money.module.css";
import { useShellData } from "./shell-data";
import { useTransactionEntry } from "./transaction-entry";
import { EditorCell, EditorFooter, EditorForm, EditorText } from "./editor-row";
import { CategorizeAction } from "./transaction-review";
import { CategoryField, spendingCategoryOptions } from "./category-field";
import { SplitFooter, SplitLine, SplitLines } from "./split-lines";
import { categoryTrack, Empty } from "./views";
import styles from "./shell.module.css";
import share from "./share.module.css";
import local from "./person-register.module.css";
import editorStyles from "./transaction-entry.module.css";
import { PersonAvatar, UserAvatar } from "./user-avatar";

type Row = View["partnerLedger"][number];

// Which way a shared cost runs: what they owe you for, or what you owe them
// for. Settlements and repayments pay these down, so they show only with
// everything.
type PersonSide = "owed" | "owing";

function sharedCost(row: Row) {
  return row.kind === "purchase" || row.kind === "refund";
}

function sideOf(row: Row): PersonSide | null {
  if (!sharedCost(row)) return null;
  return row.change > 0 ? "owed" : row.change < 0 ? "owing" : null;
}

export type LedgerFilters = {
  side?: PersonSide;
  month?: string;
  oldestFirst?: boolean;
};

// Payments have a bank date, but no link to the month they cover. Only
// All months includes them. A month shows what the shared costs came to.
function partnerRows(view: View, account: Account, month?: string) {
  const rows = account.closed
    ? (view.formerPartnerLedgers[account.id] ?? [])
    : view.partnerLedger;
  return month
    ? rows.filter((row) => sharedCost(row) && row.date.startsWith(month))
    : rows;
}

export function PersonFilters({
  account,
  value,
  onChange,
}: {
  account: Account;
  value: LedgerFilters;
  onChange: (filters: LedgerFilters) => void;
}) {
  const sides: [PersonSide, string][] = [
    ["owed", "Owed to you"],
    ["owing", "Owed by you"],
  ];
  const SortIcon = value.oldestFirst
    ? ArrowUpNarrowWideIcon
    : ArrowDownWideNarrowIcon;
  return (
    <>
      <Button
        size="sm"
        aria-pressed={!value.side}
        onClick={() => onChange({ ...value, side: undefined })}
      >
        All
      </Button>
      {sides.map(([side, label]) => (
        <Button
          key={side}
          size="sm"
          aria-pressed={value.side === side}
          onClick={() =>
            onChange({ ...value, side: value.side === side ? undefined : side })
          }
        >
          {label}
        </Button>
      ))}
      <Menu
        label="Transaction month and order"
        trigger={
          <Button size="sm">
            <SortIcon aria-hidden />
            <span className={local.monthLabel}>
              {value.month ? shortMonth(value.month) : "All months"}
            </span>
            <span className="sr-only">
              {value.oldestFirst ? "Oldest first" : "Newest first"}
            </span>
            <ChevronDownIcon aria-hidden />
          </Button>
        }
      >
        <MenuRadioGroup
          value={value.oldestFirst ? "oldest" : "newest"}
          onValueChange={(order) =>
            onChange({ ...value, oldestFirst: order === "oldest" })
          }
        >
          <MenuRadioItem value="newest" title="Newest first" />
          <MenuRadioItem value="oldest" title="Oldest first" />
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuRadioGroup
          value={value.month ?? "all"}
          onValueChange={(month) =>
            onChange({ ...value, month: month === "all" ? undefined : month })
          }
        >
          <MenuRadioItem value="all" title="All months" />
          <LedgerMonths account={account} />
        </MenuRadioGroup>
      </Menu>
    </>
  );
}

// Only build the choices when the menu opens. The full ledger already
// runs newest first, independently of the current search and filters.
function LedgerMonths({ account }: { account: Account }) {
  const { view } = useTransactionEntry();
  const months = new Set(
    partnerRows(view, account)
      .filter(sharedCost)
      .map((row) => row.date.slice(0, 7)),
  );
  return [...months].map((month) => (
    <MenuRadioItem key={month} value={month} title={monthName(month)} />
  ));
}

// A person's account: what's owed either way, live, and the envelope beside
// it that holds money against it. The partner, also on Caishen, settles up
// through both budgets' bank imports; anyone else pays you back by hand or
// in an import of yours. A former partner's reads as it stood when it
// closed.
export function PersonSummary({
  account,
  month,
}: {
  account: Account;
  month?: string;
}) {
  const { categories } = useShellData();
  const { view } = useTransactionEntry();
  if (month) {
    const net = partnerRows(view, account, month).reduce(
      (total, row) => total + row.change,
      0,
    );
    const hasPayments = partnerRows(view, account).some(
      (row) => !sharedCost(row) && row.date >= month,
    );
    return (
      <div className={styles.accountSummary}>
        <dl className={styles.balances}>
          <div data-total>
            <dt>
              <span>
                {owedSentence(account.name, net)} for{" "}
                {monthName(month).split(" ")[0]}
              </span>
              {hasPayments && " · Before payments"}
            </dt>
            <dd className={local.owed}>{money(Math.abs(net))}</dd>
          </div>
        </dl>
      </div>
    );
  }
  const envelope = categories.find(
    (category) => category.pairs?.accountId === account.id,
  );
  const linked = isLinkedPerson(account);
  const request = linked ? view.partnerRequest : undefined;
  const asker =
    request?.requesterId === view.budget.userId ? "You" : account.name;
  const balance = account.balance;
  return (
    <>
      <div className={styles.accountSummary}>
        <dl className={styles.balances}>
          <div data-total>
            <dt>
              {!account.closed
                ? owedSentence(account.name, balance)
                : balance > 0
                  ? `${account.name} owed you`
                  : balance < 0
                    ? `You owed ${account.name}`
                    : `You and ${account.name} were even`}
            </dt>
            <dd className={local.owed}>{money(Math.abs(balance))}</dd>
          </div>
          {request && (
            <div>
              <dt>
                {asker} asked for {money(request.amount)} on{" "}
                {shortDay(request.date)}
              </dt>
              <dd>
                {request.left > 0
                  ? `${money(request.left)} left`
                  : "Paid in full"}
              </dd>
            </div>
          )}
          {envelope && !account.closed && (
            <div>
              <dt>
                {envelope.name} envelope
                {envelope.assigned > 0 &&
                  ` · ${money(envelope.assigned)} float`}
              </dt>
              <dd className={local.envelope} data-state={envelope.funding}>
                {money(envelope.available)}
              </dd>
            </div>
          )}
        </dl>
        <div className={styles.summaryActions}>
          {account.closed ? (
            <span className={styles.reconciledLabel}>
              Closed {shortDay(account.closed.at.slice(0, 10))} · frozen as it
              stood
            </span>
          ) : linked ? (
            <>
              <span className={styles.reconciledLabel}>
                On Caishen · shared with {account.name}
              </span>
              {balance > 0 ? (
                <RequestPopover account={account} />
              ) : balance < 0 ? (
                <PayPopover key={balance} account={account} />
              ) : null}
            </>
          ) : (
            <>
              <span className={styles.reconciledLabel}>
                Only you see {account.name}.
              </span>
              <RecordRepayment account={account} />
            </>
          )}
        </div>
      </div>
      {request && request.left > 0 && (
        <RequestProgress
          request={request}
          asker={asker === "You" ? "you" : asker}
          today={today(view.budget.settings.timezone)}
        />
      )}
    </>
  );
}

// A request is a record, not a reminder: how much, when, and what's been
// paid toward it since.
function RequestProgress({
  request,
  asker,
  today,
}: {
  request: NonNullable<View["partnerRequest"]>;
  asker: string;
  today: string;
}) {
  const ratio = request.paid / request.amount;
  const days = Math.round(
    (Date.parse(`${today}T12:00:00Z`) -
      Date.parse(`${request.date}T12:00:00Z`)) /
      86_400_000,
  );
  return (
    <div className={local.requestStrip}>
      <span className={local.requestTrack} aria-hidden>
        <span style={{ transform: `scaleX(${ratio})` }} />
      </span>
      <span>
        {money(request.paid)} of {money(request.amount)} paid since {asker}{" "}
        asked{" "}
        {days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`}
      </span>
    </div>
  );
}

// Asking the partner to pay: an amount, dated today. Settlements from them
// count toward it until it's paid.
function RequestPopover({ account }: { account: Account }) {
  const { view, saveCommand } = useTransactionEntry();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  return (
    <Popover
      label={`Request money from ${account.name}`}
      trigger={
        <Button size="sm" variant="primary">
          Request money
        </Button>
      }
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) return;
        setText((account.balance / 100).toFixed(2));
        setError("");
      }}
      align="end"
      size="form"
      arrow
    >
      <form
        className={moveStyles.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const reading = readAmount(text);
          if (!reading.ok) return setError(reading.message);
          const cents = reading.cents;
          if (cents <= 0) return setError("Enter an amount, like 250.00.");
          const failure = saveCommand(
            {
              type: "partner.request",
              id: newId(),
              requestId: newId(),
              date: today(view.budget.settings.timezone),
              amount: cents,
            },
            `Asked ${account.name} for ${money(cents)}. It’s on both ledgers.`,
          );
          if (failure) return setError(failure);
          setOpen(false);
        }}
      >
        <div className={moveStyles.header}>
          <strong>Request from {account.name}</strong>
        </div>
        <div className={moveStyles.fieldSlot}>
          <Field
            label="Amount"
            error={error || undefined}
            hint={`${account.name} sees it on the ledger with today’s date. Settlements count toward it until it’s paid. No deadline, no reminders.`}
          >
            <AmountInput
              value={text}
              onChange={(value) => {
                if (!sameAmount(text, value)) setError("");
                setText(value);
              }}
            />
          </Field>
        </div>
        <div className={moveStyles.footer}>
          <Button size="sm" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" type="submit">
            Request
          </Button>
        </div>
      </form>
    </Popover>
  );
}

// Paying the partner happens in your bank. This says how it'll be
// recognized, and copies the amount to send.
function PayPopover({ account }: { account: Account }) {
  const { view } = useTransactionEntry();
  const [open, setOpen] = useState(false);
  const amount = -account.balance;
  const request = view.partnerRequest;
  const funding = view.partnerFunding;
  const { copy, status } = useCopyText((amount / 100).toFixed(2));
  const copied = status === "copied";
  return (
    <Popover
      label={`Pay ${account.name}`}
      trigger={
        <Button size="sm" variant="primary">
          Pay {account.name}
        </Button>
      }
      open={open}
      onOpenChange={setOpen}
      align="end"
      size="form"
      arrow
    >
      <div className={moveStyles.form}>
        <div className={moveStyles.header}>
          <strong>Pay {account.name}</strong>
          <span className={moveStyles.balance}>{money(amount)}</span>
        </div>
        <div className={local.popoverBody}>
          <p>
            Send it from your bank, by Zelle or a transfer, in any amount. When
            it imports to both budgets, it&rsquo;s matched by amount, date, and
            direction, and the balance updates for you both.
          </p>
          {request &&
            request.requesterId !== view.budget.userId &&
            request.left > 0 && (
              <p className={styles.faint}>
                {account.name} asked for {money(request.amount)} on{" "}
                {shortDay(request.date)}. {money(request.left)} is left.
              </p>
            )}
          {funding?.owed === amount && (
            <p className={styles.faint}>
              {money(funding.setAside)} set aside in your {account.name}{" "}
              envelope
              {funding.stillToFund > 0 &&
                `, ${money(funding.stillToFund)} still to fund`}
              .
            </p>
          )}
          {status === "failed" && (
            <FormError>
              Couldn’t copy. Enter the amount in your bank instead.
            </FormError>
          )}
        </div>
        <div className={moveStyles.footer}>
          <Button size="sm" disabled={status === "copying"} onClick={copy}>
            {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            {copied ? "Copied" : "Copy amount"}
          </Button>
          <Button size="sm" variant="primary" onClick={() => setOpen(false)}>
            Done
          </Button>
        </div>
      </div>
    </Popover>
  );
}

// Whether you can give an entry your own category: your side of what your
// partner paid. What you paid carries its transaction's category.
function categorizable(row: Row, you: string, closed: boolean) {
  return !closed && Boolean(row.entryId) && row.payerId !== you;
}

type EditorField = "category" | "amount";
type Transaction = View["budget"]["transactions"][number];

function sharedLine(transaction: Transaction, lineId: string | undefined) {
  const line = counterpartyLines(transaction).find(
    (line) => line.id === lineId,
  );
  if (!line) throw new Error("Missing ledger line.");
  return line;
}

// An unlinked person's entries as ledger rows, newest first, so every
// person reads through one register: your shares of what you paid for
// them, refunds of those, and what they paid you back.
function personLedger(view: View, account: Account): Row[] {
  const transactions = new Map(
    view.budget.transactions.map((item) => [item.id, item]),
  );
  let balance = 0;
  return counterpartyRegisterEntries(view.budget, { accountId: account.id })
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry): Row => {
      const transaction = transactions.get(entry.transactionId);
      if (!transaction) throw new Error("Missing ledger transaction.");
      const repayment = entry.kind === "repayment";
      const line = repayment
        ? undefined
        : sharedLine(transaction, entry.lineId);
      const theirs = Math.abs(entry.amount);
      const shared = line ? Math.abs(line.amount) : theirs;
      balance += entry.amount;
      return {
        id: entry.id,
        kind: repayment
          ? "repayment"
          : entry.kind === "refund"
            ? "refund"
            : "purchase",
        date: entry.date,
        payee: entry.payee,
        memo: transaction.memo,
        status: transaction.status,
        // They paid you back; you paid for everything else.
        payerId: repayment ? account.id : view.budget.userId,
        shared,
        you: repayment ? 0 : shared - theirs,
        partner: theirs,
        change: entry.amount,
        balance,
        categoryId: line?.categoryId,
        needsCategory: false,
        transactionId: entry.transactionId,
        lineId: line?.id,
        // A bank import waits for your review.
        confirmed: transaction.reviewed === false ? false : undefined,
        shareMode: { mode: "edit" },
        history: [],
      };
    })
    .reverse();
}

// A person's ledger, as a register: clicking an entry selects it, and
// clicking it again opens it at the field clicked, settlements included.
// The partner's entries you can categorize can be checked and categorized
// together.
export function PersonRegister({
  account,
  query,
  filters,
  selectedId,
  onSelect,
  checked,
  onCheck,
  onJump,
}: {
  account: Account;
  query: string;
  filters: LedgerFilters;
  // Opens a transaction in its own account's register.
  onJump: (transaction: {
    id: string;
    accountId: string;
    date: string;
  }) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  checked: string[];
  onCheck: (ids: string[], value: boolean) => void;
}) {
  const entry = useTransactionEntry();
  const { view } = entry;
  const you = view.budget.userId;
  const [editing, setEditing] = useState<{
    id: string;
    field: EditorField;
  } | null>(null);
  // A former partner's ledger reads as it stood when it closed.
  const closed = Boolean(account.closed);
  const linked = isLinkedPerson(account);
  const { partner } = useShellData();
  const image = linked ? partner?.imageUrl : null;
  const { side, month, oldestFirst } = filters;
  const ledger =
    closed || linked
      ? partnerRows(view, account, month)
      : personLedger(view, account);
  const showBalance = !month && !side;
  const name = (id: string | undefined) =>
    view.categories.find((item) => item.id === id)?.name;
  const search = query.trim().toLowerCase();
  const payee = (row: Row) => settlementPayee(row, view, account.name);
  const filtered = side ? ledger.filter((row) => sideOf(row) === side) : ledger;
  const rows = filtered.filter(
    (row) =>
      !search ||
      [
        payee(row),
        row.memo,
        name(row.categoryId),
        money(row.shared),
        money(row.change),
      ]
        .join(" ")
        .toLowerCase()
        .includes(search),
  );
  if (oldestFirst) rows.reverse();
  const checkable = (row: Row) => categorizable(row, you, closed);
  const checkedIds = new Set(checked);
  const selected = rows.filter(
    (row) => checkable(row) && checkedIds.has(row.id),
  );
  // The one selected entry you paid traces back to its transaction, in its
  // own account's register.
  const wayToTransaction = (): Way | null => {
    if (checked.length > 1 || (checked[0] && checked[0] !== selectedId))
      return null;
    const row = rows.find((item) => item.id === selectedId);
    const transaction = view.budget.transactions.find(
      (item) => item.id === row?.transactionId && !item.removed,
    );
    const name = view.accounts.find(
      (item) => item.id === transaction?.accountId,
    )?.name;
    if (!transaction || !name) return null;
    return {
      name,
      label: `Open in ${name}`,
      forward: true,
      onGo: () => onJump(transaction),
    };
  };
  const rowCells = (row: Row): RowCells => {
    const settlement = Boolean(row.settlementId);
    const unconfirmed = row.confirmed === false;
    // Who fronted the shared cost, or got its refund back. "Paid" alone
    // could also mean paid back, which is what a settlement does.
    const yours = row.payerId === view.budget.userId;
    const paidBy =
      row.kind === "repayment" || settlement
        ? null
        : row.kind === "refund"
          ? `Refund to ${yours ? "you" : account.name}`
          : `${yours ? "You" : account.name} fronted`;
    const cells: RowCells = {
      date: (
        <span className={`${styles.truncate} ${styles.muted}`}>
          {shortDay(row.date)}
        </span>
      ),
      payee: (
        <>
          {/* Who fronted it leads the row, so a glance down the faces
            shows who paid at the register. Settlements keep the space. */}
          {paidBy ? (
            <span className={local.fronted} title={paidBy}>
              {yours ? (
                <UserAvatar fallback="You" />
              ) : (
                <PersonAvatar name={account.name} imageUrl={image} />
              )}
              <span className="sr-only">{paidBy}</span>
            </span>
          ) : (
            <span className={local.fronted} aria-hidden />
          )}
          <span className={styles.truncate}>{payee(row)}</span>
        </>
      ),
      category: row.needsCategory ? (
        <Tag tone="attention">Needs category</Tag>
      ) : settlement ? (
        unconfirmed ? (
          <Tag tone="attention">Confirm</Tag>
        ) : (
          <span className={styles.faint}>Settlement</span>
        )
      ) : row.kind === "repayment" ? (
        unconfirmed ? (
          <Tag tone="attention">Review</Tag>
        ) : (
          <span className={styles.faint}>Repayment</span>
        )
      ) : row.you === 0 ? (
        <span className={styles.faint}>Not yours</span>
      ) : (
        <span className={styles.muted}>
          {row.lines ? "Split" : (name(row.categoryId) ?? "No category")}
        </span>
      ),
      // Each cell carries its own tone, so it reads the same in the row
      // and in the editor.
      balance: showBalance ? (
        <span className={styles.muted}>{money(row.balance)}</span>
      ) : null,
    };
    return cells;
  };
  const amountTracks = showBalance ? "7rem 7rem" : "7rem";
  const register = (
    <Register
      aria-label={`${account.name} ledger`}
      // A running balance only adds up across the whole ledger.
      columns={[
        { key: "date", label: "Date", optional: true },
        { key: "payee", label: "Payee" },
        { key: "category", label: "Your category" },
        { key: "memo", label: "Memo", roomy: true },
        { key: "amount", label: "Amount", numeric: true },
        ...(!showBalance
          ? []
          : [
              {
                key: "balance",
                label: "Balance",
                numeric: true,
                optional: true,
              },
            ]),
        { key: "status", label: "", optional: true },
      ]}
      layout={{
        wide: `5.5rem minmax(0, 1.4fr) ${categoryTrack} minmax(0, 1fr) ${amountTracks} 16px`,
        medium: `5.5rem minmax(0, 1.4fr) ${categoryTrack} ${amountTracks} 16px`,
        narrow: `minmax(0, 1.2fr) ${categoryTrack} auto`,
        compact: "minmax(0, 1fr) auto",
      }}
      rows={rows}
      cells={(row) => {
        const cells = rowCells(row);
        const settlement = Boolean(row.settlementId);
        return {
          label: row.payee,
          review: row.needsCategory
            ? "Needs a category"
            : row.confirmed !== false
              ? undefined
              : settlement
                ? "Needs confirming"
                : "Needs review",
          attributes: { "data-entry-row": row.id },
          content: (
            <>
              <span className={styles.rowName} data-column="date" data-optional>
                {cells.date}
              </span>
              <span className={styles.rowName} data-column="payee">
                {cells.payee}
              </span>
              <span className={styles.truncate} data-column="category">
                <span className={local.inlineDate}>{cells.date} · </span>
                {cells.category}
              </span>
              <span
                className={`${styles.truncate} ${styles.faint}`}
                data-column="memo"
                data-roomy
              >
                {row.memo}
              </span>
              <span
                className={styles.numeric}
                data-column="amount"
                aria-label={owedLabel(row.change)}
              >
                {money(row.change, true)}
              </span>
              {cells.balance && (
                <span
                  className={styles.numeric}
                  data-column="balance"
                  data-optional
                >
                  {cells.balance}
                </span>
              )}
              <span data-optional />
            </>
          ),
        };
      }}
      checkable={checkable}
      selectedId={selectedId}
      onSelect={onSelect}
      checked={checked}
      onCheck={onCheck}
      onOpen={(row, column) => {
        if (editing || !(row.entryId ?? row.lineId ?? row.settlementId)) return;
        setEditing({
          id: row.id,
          field:
            column === "category" && checkable(row) ? "category" : "amount",
        });
      }}
      editingId={rows.find((row) => row.id === editing?.id)?.id}
      renderEditor={(row) =>
        row &&
        editing &&
        (row.settlementId ? (
          <SettlementEditor
            settlementId={row.settlementId}
            row={row}
            cells={rowCells(row)}
            partnerName={account.name}
            onClose={() => setEditing(null)}
          />
        ) : (
          <EntryEditor
            row={row}
            cells={rowCells(row)}
            partnerName={account.name}
            linked={linked}
            categoryEditable={checkable(row)}
            focus={editing.field}
            onJump={onJump}
            onClose={() => setEditing(null)}
          />
        ))
      }
      empty={
        closed ? (
          <Empty title="Nothing was shared." icon={UsersIcon}>
            You and {account.name} didn’t share a cost before they parted.
          </Empty>
        ) : (
          <Empty title="Nothing owed yet." icon={UsersIcon}>
            {linked
              ? `When you and ${account.name} share a cost, what one of you owes the other shows here, in both budgets.`
              : `When you pay for ${account.name}, give the expense a share and what they owe you shows here. Only you see it.`}
          </Empty>
        )
      }
      noMatch={
        filtered.length ? (
          <Empty
            title={`No entries match “${query.trim()}”.`}
            icon={SearchIcon}
          >
            Search looks at payees, memos, categories, and amounts.
          </Empty>
        ) : month ? (
          <Empty
            title={`No matching entries in ${monthName(month)}.`}
            icon={SearchIcon}
          >
            {side
              ? "Choose All to see both sides, or try another month."
              : "Choose All months to see the full ledger."}
          </Empty>
        ) : ledger.length ? (
          <Empty
            title={
              side === "owed"
                ? `Nothing ${account.name} owes you for.`
                : `Nothing you owe ${account.name} for.`
            }
            icon={UsersIcon}
          >
            {side === "owed"
              ? `Costs you paid and shared with ${account.name} show here.`
              : `Costs ${account.name} paid and shared with you show here.`}
          </Empty>
        ) : undefined
      }
      actionBar={
        <PersonActions
          selected={selected}
          onCheck={onCheck}
          disabled={Boolean(entry.session) || editing !== null}
          way={wayToTransaction()}
        />
      }
    />
  );
  return rows.length ? (
    <div className={local.ledger}>{register}</div>
  ) : (
    register
  );
}

// The action bar over the ledger while entries are selected: the way to the
// selected entry's transaction, and the one thing checked entries share,
// your category.
function PersonActions({
  selected,
  onCheck,
  disabled,
  way,
}: {
  selected: Row[];
  onCheck: (ids: string[], value: boolean) => void;
  disabled: boolean;
  way: Way | null;
}) {
  const entry = useTransactionEntry();
  const ids = selected.map((row) => row.id);
  return (
    <ActionBar
      count={selected.length}
      onClear={() => onCheck(ids, false)}
      way={way}
    >
      <CategorizeAction
        count={selected.length}
        disabled={disabled}
        onCheck={onCheck}
        categorize={(categoryId) =>
          entry.categorizePartnerEntries(
            selected.map((row) => ({ rowId: row.id, entryId: row.entryId! })),
            categoryId,
            (rowId) => onCheck([rowId], true),
          )
        }
      />
    </ActionBar>
  );
}

// How a settlement reads in either budget: how it was sent, and to or from
// whom.
function settlementPayee(row: Row, view: View, partnerName: string) {
  if (row.kind !== "settlement") return row.payee;
  const sent = row.payerId === view.budget.userId;
  return `${row.method} ${sent ? "to" : "from"} ${partnerName}`;
}

// A settlement, opened in place like any entry. Its amount and date came
// from both banks, so every cell only reads; what's left is confirming it,
// which confirms the partner's side too, or rejecting a wrong match.
function SettlementEditor({
  settlementId,
  row,
  cells,
  partnerName,
  onClose,
}: {
  settlementId: string;
  row: Row;
  cells: RowCells;
  partnerName: string;
  onClose: () => void;
}) {
  const formId = useId();
  const { saveCommand } = useTransactionEntry();
  const [error, setError] = useState("");
  const finish = (failure: string | null) => {
    if (failure) setError(failure);
    else onClose();
  };
  const confirm = () =>
    row.confirmed
      ? onClose()
      : finish(confirmSettlement(saveCommand, settlementId, partnerName));
  const reject = () => finish(rejectSettlement(saveCommand, settlementId));
  return (
    <EditorForm
      id={formId}
      title={`Settlement ${row.change >= 0 ? "to" : "from"} ${partnerName}`}
      onSubmit={confirm}
      onCancel={onClose}
    >
      <div className={`${grid.columns} ${editorStyles.entryRow}`}>
        <EditorText column="date">{cells.date}</EditorText>
        <EditorText column="payee">{cells.payee}</EditorText>
        <EditorText column="category">{cells.category}</EditorText>
        <span className={editorStyles.spacer} data-column="memo" />
        <EditorText column="amount" numeric>
          {money(row.change, true)}
        </EditorText>
        {cells.balance && (
          <EditorText column="balance" numeric>
            {cells.balance}
          </EditorText>
        )}
        <span data-column="status" aria-hidden />
      </div>
      <EditorFooter
        actions={
          <>
            <Button size="sm" onClick={onClose}>
              {row.confirmed ? "Close" : "Cancel"}
            </Button>
            <Button size="sm" onClick={reject}>
              Reject match
            </Button>
            {!row.confirmed && (
              <Button variant="primary" size="sm" type="submit" autoFocus>
                Confirm settlement
              </Button>
            )}
          </>
        }
      >
        {error ? (
          <FormError>{error}</FormError>
        ) : (
          <span className={share.footerHint}>
            {row.confirmed
              ? "Confirmed in both budgets."
              : `Imported in both budgets. Confirming here confirms ${partnerName}’s side too.`}
          </span>
        )}
      </EditorFooter>
    </EditorForm>
  );
}

type RowCells = Record<"date" | "payee" | "category" | "balance", ReactNode>;

// How an entry's amount reads aloud: which way it moved the balance, whoever
// owed whom before it.
function owedLabel(change: number) {
  if (change > 0) return `${money(change)} more owed to you`;
  if (change < 0) return `${money(-change)} less owed to you`;
  return "Nothing owed";
}

// One line of your split as typed: its category and amount, unsigned.
type SideLine = { lineId: string; categoryId: string; amount: string };

// An entry, opened in place with the register's editor row. Its amount is
// the share of the one who didn't pay, which either partner can change; the
// category is your side of it, which only you see. The rest is the entry's,
// and reads as it does in the row.
function EntryEditor({
  row,
  cells,
  partnerName,
  linked,
  categoryEditable,
  focus,
  onJump,
  onClose,
}: {
  row: Row;
  cells: RowCells;
  partnerName: string;
  // Whether the entry shows in the person's budget too.
  linked: boolean;
  categoryEditable: boolean;
  // The field clicked to open it, which takes focus.
  focus: EditorField;
  onJump: (transaction: Transaction) => void;
  onClose: () => void;
}) {
  const formId = useId();
  const input = useRef<HTMLInputElement>(null);
  const categoryInput = useRef<HTMLInputElement>(null);
  const entry = useTransactionEntry();
  const { view } = entry;
  const paid = row.payerId === view.budget.userId;
  // The share is the part of the one who didn't pay.
  const theirShare = paid ? row.partner : row.you;
  const shareLabel = paid ? `${partnerName}’s share` : "Your share";
  const shareEditable = row.shareMode.mode !== "read";
  const [text, setText] = useState((theirShare / 100).toFixed(2));
  const [memo, setMemo] = useState(row.memo ?? "");
  const memoChanged = shareEditable && memo.trim() !== (row.memo ?? "");
  // Until you pick one, your payee memory fills in the category you gave
  // this payee last time.
  const [categoryId, setCategoryId] = useState(
    row.lines ? "" : (row.categoryId ?? row.suggestedCategoryId ?? ""),
  );
  // Your part split across categories; none when it has one category.
  const [lines, setLines] = useState<SideLine[]>(
    (row.lines ?? []).map((line) => ({
      lineId: line.id,
      categoryId: line.categoryId,
      amount: (Math.abs(line.amount) / 100).toFixed(2),
    })),
  );
  const split = lines.length > 0;
  // A click outside closes the entry, unless that would lose a change.
  const typedNow = JSON.stringify([text, categoryId, lines, memo]);
  const [typedFirst] = useState(typedNow);
  const leave = () => {
    if (typedNow === typedFirst) return onClose();
    setErrors({ form: "Save or cancel this entry first." });
    return true;
  };
  const [errors, setErrors] = useState<{
    amount?: string;
    form?: string;
    remaining?: string;
  }>({});
  const categoryOptions = spendingCategoryOptions(view);
  const lineInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const addLineButton = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    lineInputs.current[target]?.focus({ preventScroll: true });
  });
  // The field clicked takes focus, or the other one when it can't change.
  // Touch waits for a tap, so a keyboard doesn't cover the row before it's
  // read.
  useEffect(() => {
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const target =
      focus === "category"
        ? (categoryInput.current ?? input.current)
        : (input.current ?? categoryInput.current);
    target?.focus({ preventScroll: true });
  }, [focus]);
  // Your part as the amount reads now: the lines split what's typed there.
  const typed = readAmount(text);
  const part = paid ? row.you : typed.ok ? typed.cents : row.you;
  const lineCents = (line: SideLine) => {
    const reading = readAmount(line.amount);
    return reading.ok ? reading.cents : 0;
  };
  const remaining =
    part - lines.reduce((total, line) => total + lineCents(line), 0);
  const lineKey = (lineId: string, field: "category" | "amount") =>
    `${lineId}:${field}`;
  const cents = (value: number) => (value / 100).toFixed(2);
  // Splitting keeps the chosen category and your whole part on the first
  // line, and adds an empty second line.
  const startSplit = () => {
    const first = newId();
    setLines([
      { lineId: first, categoryId, amount: cents(part) },
      { lineId: newId(), categoryId: "", amount: "" },
    ]);
    setCategoryId("");
    focusNext.current = lineKey(first, "category");
  };
  const changeLine = (lineId: string, next: Partial<SideLine>) => {
    if (errors.remaining) setErrors({});
    setLines((current) =>
      current.map((line) =>
        line.lineId === lineId ? { ...line, ...next } : line,
      ),
    );
  };
  const addLine = () => {
    const line = {
      lineId: newId(),
      categoryId: "",
      amount: remaining > 0 ? cents(remaining) : "",
    };
    setLines([...lines, line]);
    focusNext.current = lineKey(line.lineId, "category");
  };
  // Removing the second-to-last line ends the split: the one left becomes
  // your category.
  const removeLine = (lineId: string) => {
    const rest = lines.filter((line) => line.lineId !== lineId);
    if (rest.length > 1) {
      setLines(rest);
      addLineButton.current?.focus({ preventScroll: true });
      return;
    }
    setLines([]);
    setCategoryId(rest[0]?.categoryId ?? "");
    categoryInput.current?.focus({ preventScroll: true });
  };
  const unchangedSplit =
    row.lines?.length === lines.length &&
    row.lines.every(
      (line, index) =>
        line.id === lines[index]!.lineId &&
        line.categoryId === lines[index]!.categoryId &&
        Math.abs(line.amount) === lineCents(lines[index]!),
    );
  const saveSplit = () => {
    if (unchangedSplit && !row.needsCategory) return null;
    const sign = row.kind === "refund" ? 1 : -1;
    return entry.saveCommand(
      {
        type: "partner.categorize",
        id: newId(),
        entryId: row.entryId!,
        categoryId: null,
        lines: lines.map((line) => ({
          lineId: line.lineId,
          categoryId: line.categoryId,
          amount: sign * lineCents(line),
        })),
      },
      `Your ${money(part)} of ${row.payee} is split across ${lines.length} categories. Only you see that.`,
    );
  };
  const saveCategory = () => {
    if (!categoryEditable) return null;
    if (split) return saveSplit();
    if (!categoryId || (categoryId === row.categoryId && !row.lines))
      return null;
    const label = categoryOptions.find(
      (option) => option.value === categoryId,
    )?.label;
    return categorizePurchase(
      entry.saveCommand,
      { entryId: row.entryId!, amount: part, payee: row.payee },
      categoryId,
      label,
    );
  };
  // Why the lines can't save yet, if they can't.
  const splitIssue = () => {
    if (!split) return null;
    if (lines.some((line) => !line.categoryId))
      return "Choose a category for every line.";
    if (lines.some((line) => !lineCents(line)))
      return "Enter an amount on every line.";
    if (remaining) return `The lines must add up to your ${money(part)}.`;
    return null;
  };
  // The share and memo save together, as one change to the purchase.
  const saveShare = (cents: number) => {
    const shareChanged = cents !== theirShare;
    if (!shareChanged && !memoChanged) return null;
    const notice = !shareChanged
      ? `Saved the memo on ${row.payee}.${linked ? ` ${partnerName} sees it too.` : ""}`
      : cents === 0
        ? `Wrote off the share of ${row.payee}.${linked ? " Both ledgers show $0.00 now." : ""}`
        : `${shareLabel} of ${row.payee} is ${money(cents)}.${linked ? " Both budgets updated." : ""}`;
    const nextMemo = memoChanged ? memo.trim() : undefined;
    // Your own imported purchase saves like its Share cell; anything else
    // goes through the shared entry, which changes the payer's transaction.
    if (row.transactionId) {
      const transaction = view.budget.transactions.find(
        (item) => item.id === row.transactionId,
      );
      if (!transaction) throw new Error("Missing ledger transaction.");
      const line = sharedLine(transaction, row.lineId);
      if (!line.counterpartyShare) throw new Error("Missing ledger share.");
      return entry.saveShare(
        transaction.id,
        line.id,
        { ...line.counterpartyShare, amount: cents },
        notice,
        { memo: nextMemo, onJump },
      );
    }
    return entry.saveCommand(
      {
        type: "partner.edit",
        id: newId(),
        entryId: row.entryId!,
        share: cents,
        memo: nextMemo,
        recordedAt: new Date().toISOString(),
      },
      notice,
    );
  };
  const save = () => {
    const reading = shareEditable
      ? readShare(text, row.shared)
      : { ok: true as const, cents: theirShare };
    if (!reading.ok) return setErrors({ amount: reading.message });
    const cents = reading.cents;
    const issue = splitIssue();
    if (issue) return setErrors({ remaining: issue });
    // A split saves after the share, so its lines split the part the share
    // leaves you.
    const failure = split
      ? (saveShare(cents) ?? saveCategory())
      : (saveCategory() ?? saveShare(cents));
    if (failure) return setErrors({ form: failure });
    onClose();
  };
  const hint =
    row.shareMode.mode === "read"
      ? row.shareMode.reason
      : categoryEditable && row.needsCategory && categoryId
        ? `Filled in from ${row.payee} last time. Only you see your category.`
        : undefined;
  const editable = shareEditable || categoryEditable;
  // Empty on a split's rows, where the memo stays with the whole entry.
  const memoSpacer = (
    <span className={editorStyles.spacer} data-column="memo" />
  );
  // The columns before Category, empty on a split's rows.
  const leadingColumns = (
    <>
      <span className={editorStyles.spacer} data-column="date" />
      <span className={editorStyles.spacer} data-column="payee" />
    </>
  );
  return (
    <EditorForm
      id={formId}
      title="Edit shared entry"
      onSubmit={editable ? save : onClose}
      onCancel={onClose}
      onLeave={leave}
    >
      <div className={`${grid.columns} ${editorStyles.entryRow}`}>
        <EditorText column="date">{cells.date}</EditorText>
        <EditorText column="payee">{cells.payee}</EditorText>
        {categoryEditable ? (
          <EditorCell column="category" label="Your category">
            <CategoryField
              inputRef={categoryInput}
              value={categoryId}
              split={split}
              onSplit={part > 0 ? startSplit : undefined}
              options={categoryOptions}
              placeholder="Category"
              onChange={(next) => {
                setCategoryId(next);
                setLines([]);
              }}
              onPicked={() => {
                if (!window.matchMedia("(pointer: fine)").matches) return;
                (input.current ?? categoryInput.current)?.focus({
                  preventScroll: true,
                });
              }}
            />
          </EditorCell>
        ) : (
          <EditorText column="category">{cells.category}</EditorText>
        )}
        {shareEditable ? (
          <EditorCell column="memo" label="Memo">
            <TextInput
              value={memo}
              onChange={setMemo}
              maxLength={500}
              placeholder="Memo"
            />
          </EditorCell>
        ) : row.memo ? (
          <EditorText column="memo">
            <span className={`${styles.truncate} ${styles.faint}`}>
              {row.memo}
            </span>
          </EditorText>
        ) : (
          memoSpacer
        )}
        {shareEditable ? (
          <EditorCell column="amount" label={shareLabel} error={errors.amount}>
            <AmountInput
              inputRef={input}
              negative={row.change < 0}
              align="end"
              value={text}
              onChange={(value) => {
                if (errors.amount && !sameAmount(text, value)) setErrors({});
                setText(value);
              }}
            />
          </EditorCell>
        ) : (
          <EditorText column="amount" numeric>
            {money(row.change, true)}
          </EditorText>
        )}
        {cells.balance && (
          <EditorText column="balance" numeric>
            {cells.balance}
          </EditorText>
        )}
        <span data-column="status" aria-hidden />
      </div>
      {split && (
        <SplitLines>
          {lines.map((line, index) => {
            const number = index + 1;
            return (
              <SplitLine
                key={line.lineId}
                number={number}
                onRemove={() => removeLine(line.lineId)}
              >
                {leadingColumns}
                <EditorCell column="category" label={`Line ${number} category`}>
                  <CategoryField
                    inputRef={(element) => {
                      lineInputs.current[lineKey(line.lineId, "category")] =
                        element;
                    }}
                    value={line.categoryId}
                    options={categoryOptions}
                    placeholder="Category"
                    onChange={(next) =>
                      // A line takes what's left of your part when it has
                      // no amount yet, so the last line needs no typing.
                      changeLine(line.lineId, {
                        categoryId: next,
                        ...(!line.amount.trim() && remaining > 0
                          ? { amount: cents(remaining) }
                          : {}),
                      })
                    }
                    onPicked={() => {
                      if (!window.matchMedia("(pointer: fine)").matches) return;
                      focusNext.current = lineKey(line.lineId, "amount");
                    }}
                  />
                </EditorCell>
                {memoSpacer}
                <EditorCell column="amount" label={`Line ${number} amount`}>
                  <AmountInput
                    inputRef={(element) => {
                      lineInputs.current[lineKey(line.lineId, "amount")] =
                        element;
                    }}
                    negative={row.change < 0}
                    align="end"
                    value={line.amount}
                    onChange={(amount) => changeLine(line.lineId, { amount })}
                  />
                </EditorCell>
                <span className={editorStyles.spacer} data-column="balance" />
              </SplitLine>
            );
          })}
          <SplitFooter
            leading={leadingColumns}
            between={memoSpacer}
            addRef={addLineButton}
            onAdd={addLine}
            remaining={remaining}
            total={part}
            error={errors.remaining}
            column="amount"
          />
        </SplitLines>
      )}
      <EditorFooter
        actions={
          editable ? (
            <>
              <Button size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button variant="primary" size="sm" type="submit">
                Save
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={onClose}>
              Close
            </Button>
          )
        }
      >
        {errors.form ? (
          <FormError>{errors.form}</FormError>
        ) : (
          hint && <span className={share.footerHint}>{hint}</span>
        )}
      </EditorFooter>
    </EditorForm>
  );
}
