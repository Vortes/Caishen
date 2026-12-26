import { readAmount, type AmountReading } from "~/components/budget/amount";
import { today } from "~/components/budget/format";
import type { View } from "~/components/budget/types";
import type { BankImport } from "./import-draft";
import {
  isCleared,
  type Command,
  type CounterpartyShare,
} from "~/domain/engine";
import { budgetDay, isCalendarDate } from "~/domain/calendar-date";
import { shareBasis, type ShareBasis } from "~/domain/counterparty";
import {
  classifyRegisterEntry,
  directEntryAccounts,
} from "~/domain/register-entry";
import {
  registerPayee,
  transferPayee,
  transferNeedsCategory,
  READY_TO_ASSIGN,
} from "~/domain/transfers";
import { reimbursementShareForPayee } from "~/domain/payee-memory";

type Transaction = View["budget"]["transactions"][number];

export type TransactionUpsert = Extract<
  Command,
  { type: "transaction.upsert" }
>;

export type PreparedTransactionChange = {
  rowIds: string[];
  summary: string;
} & (
  | { imported: BankImport; command: TransactionUpsert }
  | { imported?: never; command: Command }
);

// The category list's Split choice, which never names a category.
export const SPLIT = "\u0000split";

export type DraftShare = {
  accountId: string;
  amount: string;
  // Keep the sizing choice through intermediate totals while typing.
  basis?: ShareBasis;
};

export function draftShare(share: CounterpartyShare): DraftShare {
  return { ...share, amount: (share.amount / 100).toFixed(2) };
}

export function draftShareBasis(share: DraftShare, amount: number) {
  return (
    share.basis ??
    shareBasis({
      amount,
      counterpartyShare: {
        accountId: share.accountId,
        amount: parseAmount(share.amount) ?? 0,
      },
    })
  );
}

// One line of a split: part of the amount, in one category.
export type DraftLine = {
  lineId: string;
  categoryId: string;
  outflow: string;
  inflow: string;
  counterpartyShare?: DraftShare | null;
};

export type TransactionDraft = {
  accountId: string;
  date: string;
  payee: string;
  transferAccountId: string;
  loanId: string;
  interest: string;
  categoryId: string;
  outflow: string;
  inflow: string;
  status: "pending" | "posted";
  // YNAB's C column. A new transaction starts uncleared, like YNAB's.
  cleared: boolean;
  expenseMonth: string;
  memo: string;
  counterpartyShare?: DraftShare | null;
  // Two or more when the amount is split across categories; none otherwise.
  lines: DraftLine[];
};

// A field that can be in error: one of the draft's, one of a split line's,
// or what the split's lines leave unassigned.
type LineField =
  `lines.${string}.${"categoryId" | "counterpartyShare" | "outflow" | "inflow"}`;
export type DraftFieldKey = keyof TransactionDraft | LineField | "remaining";
export const lineField = (
  lineId: string,
  field: "categoryId" | "counterpartyShare" | "outflow" | "inflow",
): LineField => `lines.${lineId}.${field}`;

export type TransactionDraftFields = Partial<Record<DraftFieldKey, string>>;

export class TransactionDraftError extends Error {
  readonly fields: TransactionDraftFields;

  constructor(fields: TransactionDraftFields) {
    super(Object.values(fields)[0] ?? "Check your transaction details.");
    this.name = "TransactionDraftError";
    this.fields = fields;
  }
}

export function assertTransactionDraftCurrent(
  initial?: Transaction,
  latest?: Transaction,
  savedOperationId?: string,
): void {
  if (!initial) {
    if (!latest) return;
    if (
      !latest.removed &&
      savedOperationId &&
      latest.history.at(-1)?.operationId === savedOperationId
    )
      return;
    throw new Error(
      "This transaction was already saved. Close this editor and reopen it to review the latest values.",
    );
  }
  if (
    latest &&
    !latest.removed &&
    (latest.revision === initial.revision ||
      (savedOperationId &&
        latest.history.at(-1)?.operationId === savedOperationId))
  )
    return;
  throw new Error(
    "This transaction changed in another session. Close this editor and reopen it to review the latest values.",
  );
}

export function createTransactionDraft(
  view: View,
  month: string,
  transaction?: Transaction,
  defaultAccountId?: string,
): TransactionDraft {
  const account = view.accounts.find(
    (item) => item.id === (transaction?.accountId ?? defaultAccountId),
  );
  const entry = transaction
    ? classifyRegisterEntry(view.budget, transaction)
    : undefined;
  const counterpart =
    entry && "counterpart" in entry.shape ? entry.shape.counterpart : undefined;
  const loan = entry && "loan" in entry.shape ? entry.shape.loan : undefined;
  const payment = loan?.payments.find(
    (item) => item.id === transaction?.linkedId,
  );
  return {
    transferAccountId: counterpart?.accountId ?? "",
    loanId: loan?.id ?? "",
    interest: payment ? (payment.interest / 100).toFixed(2) : "",
    accountId:
      transaction?.accountId ??
      account?.id ??
      directEntryAccounts(view.accounts)[0]?.id ??
      "",
    date: transaction?.date ?? today(view.budget.settings.timezone),
    payee: transaction ? registerPayee(view.budget, transaction) : "",
    categoryId:
      transaction?.categoryId ??
      (transaction?.lines?.length === 1
        ? transaction.lines[0]?.categoryId
        : undefined) ??
      (transaction &&
      !transaction.counterpartyShare &&
      (entry?.fields.budgetSide === "other" && counterpart
        ? counterpart.amount
        : transaction.amount) > 0
        ? READY_TO_ASSIGN
        : ""),
    ...amountFields(transaction?.amount ?? 0),
    status: transaction?.status ?? "posted",
    cleared: transaction ? isCleared(transaction) : false,
    expenseMonth: transaction?.expenseMonth ?? month,
    memo: transaction?.memo ?? "",
    counterpartyShare: (() => {
      const share =
        transaction?.counterpartyShare ??
        (transaction?.lines?.length === 1
          ? transaction.lines[0]?.counterpartyShare
          : undefined) ??
        (transaction?.kind === "purchase" &&
        !transaction.categoryId &&
        !transaction.lines?.length
          ? reimbursementShareForPayee(view.budget, transaction)
          : undefined);
      return share ? draftShare(share) : undefined;
    })(),
    lines: (transaction?.lines?.length === 1
      ? []
      : (transaction?.lines ?? [])
    ).map((line) => ({
      lineId: line.id,
      categoryId: line.categoryId ?? "",
      counterpartyShare: line.counterpartyShare
        ? draftShare(line.counterpartyShare)
        : undefined,
      ...amountFields(line.amount),
    })),
  };
}

// Shares and split lines distinguish a card refund from a statement credit.
// The form supplies a direction while the amount is still blank.
export function draftEntryFacts(
  draft: TransactionDraft,
  {
    id,
    adjustment,
    amount,
  }: { id: string; adjustment: boolean; amount: number },
) {
  const share = (share: DraftShare | null | undefined) =>
    share
      ? {
          accountId: share.accountId,
          amount: parseAmount(share.amount.trim()) ?? 0,
        }
      : undefined;
  return {
    id,
    accountId: draft.accountId,
    date: draft.date,
    payee: draft.payee,
    amount,
    status: draft.status,
    kind: adjustment ? ("adjustment" as const) : undefined,
    categoryId:
      draft.categoryId === READY_TO_ASSIGN
        ? undefined
        : draft.categoryId || undefined,
    transferAccountId: draft.transferAccountId || undefined,
    loanId: draft.loanId || undefined,
    counterpartyShare: share(draft.counterpartyShare),
    lines: draft.lines.length
      ? draft.lines.map((line) => ({
          id: line.lineId,
          categoryId: line.categoryId || undefined,
          amount: draftAmount(line) ?? 0,
          counterpartyShare: share(line.counterpartyShare),
        }))
      : undefined,
  };
}

/** The draft's amount in signed cents, or undefined while it doesn't read. */
export function draftAmount(draft: { outflow: string; inflow: string }) {
  const outflow = draft.outflow.trim();
  const inflow = draft.inflow.trim();
  if (outflow && inflow) return undefined;
  if (!outflow && !inflow) return 0;
  const cents = parseAmount(outflow || inflow);
  return cents === undefined ? undefined : outflow ? -cents : cents;
}

/**
 * What a split's lines leave of the amount, in signed cents: negative when
 * outflow is still to be split, positive when inflow is. Undefined while an
 * amount doesn't read.
 */
export function splitRemaining(draft: TransactionDraft) {
  const total = draftAmount(draft);
  const lines = draft.lines.map(draftAmount);
  if (total === undefined || lines.some((line) => line === undefined))
    return undefined;
  return total - lines.reduce<number>((sum, line) => sum + line!, 0);
}

export function amountFields(cents: number) {
  return {
    outflow: cents < 0 ? (-cents / 100).toFixed(2) : "",
    inflow: cents > 0 ? (cents / 100).toFixed(2) : "",
  };
}

export function buildTransactionDraftCommand({
  draft,
  view,
  transaction,
  operationId,
  entityId,
}: {
  draft: TransactionDraft;
  view: View;
  transaction?: Transaction;
  operationId: string;
  entityId: string;
}): TransactionUpsert {
  const fields: TransactionDraftFields = {};
  const account = view.accounts.find((item) => item.id === draft.accountId);
  const date = draft.date.trim();
  const payee = draft.payee.trim();
  const expenseMonth = draft.expenseMonth.trim();
  const categoryId = draft.categoryId.trim();
  const outflowText = draft.outflow.trim();
  const inflowText = draft.inflow.trim();
  const transfer = Boolean(draft.transferAccountId || draft.loanId);
  const loan = view.budget.loans.find((item) => item.id === draft.loanId);
  const other = view.accounts.find(
    (item) => item.id === draft.transferAccountId,
  );
  const boundary = Boolean(
    account && other && transferNeedsCategory(account, other),
  );
  const both = outflowText && inflowText;
  const amountText = outflowText || inflowText;
  const reading = amountText && !both ? readAmount(amountText) : undefined;
  const cents = reading?.ok && reading.cents > 0 ? reading.cents : 0;
  const outflow = outflowText ? cents : 0;
  const inflow = inflowText ? cents : 0;
  const amount = inflow - outflow;
  const entry = account
    ? classifyRegisterEntry(
        view.budget,
        draftEntryFacts(
          { ...draft, date, payee, categoryId },
          {
            id: transaction?.id ?? entityId,
            adjustment: transaction?.kind === "adjustment",
            amount,
          },
        ),
      )
    : undefined;
  if (draft.transferAccountId && (!other || other.id === account?.id))
    fields.payee = "Choose a different account.";
  if (draft.loanId && (!loan || !entry?.fields.loanPayment))
    fields.payee = "Choose a loan payment from a cash account.";
  if (draft.loanId && draft.transferAccountId)
    fields.payee = "Choose one destination.";

  if (!account) fields.accountId = "Choose an account.";
  else if (transaction && account.id !== transaction.accountId)
    fields.accountId = "An existing transaction cannot move between accounts.";
  const existingEntry = transaction
    ? classifyRegisterEntry(view.budget, transaction)
    : undefined;
  if (existingEntry && !existingEntry.capabilities.edit.ok)
    fields.accountId = existingEntry.capabilities.edit.reason;
  if (!payee) fields.payee = "Enter a payee.";
  else if (payee.length > 240)
    fields.payee = "Use no more than 240 characters for the payee.";

  if (!isCalendarDate(date)) fields.date = "Enter a valid transaction date.";
  else if (date < `${view.budget.startMonth}-01`)
    fields.date = "The transaction date must be on or after the budget start.";
  else if (date > budgetDay(view.budget.settings.timezone))
    fields.date = "The transaction date must be today or earlier.";

  if (expenseMonth && !/^\d{4}-(0[1-9]|1[0-2])$/.test(expenseMonth))
    fields.expenseMonth = "Enter a valid expense month.";
  if (draft.status !== "pending" && draft.status !== "posted")
    fields.status = "Choose Pending or Posted.";

  if (reading) {
    const problem = amountProblem(reading, entry?.shape.kind === "adjustment");
    if (problem) fields[outflowText ? "outflow" : "inflow"] = problem;
  } else if (both || entry?.shape.kind !== "adjustment") {
    fields.outflow = both
      ? "Enter an outflow or an inflow, not both."
      : "Enter an outflow or an inflow.";
    fields.inflow = fields.outflow;
  }

  if (other && date < other.date)
    fields.date = "The date must be on or after both accounts opened.";
  let interest: number | undefined;
  if (loan) {
    interest = parseAmount(draft.interest.trim());
    if (interest === undefined || interest > outflow)
      fields.interest =
        "Enter confirmed interest between zero and the payment total.";
    if (!outflowText) fields.outflow = "Enter the loan payment as an outflow.";
    if (draft.status !== "posted")
      fields.payee = "Loan payments require confirmed posted activity.";
    if (categoryId !== loan.categoryId)
      fields.categoryId = "Choose the loan's payment category.";
  }
  if (boundary) {
    const budgetAmount =
      entry?.fields.budgetSide === "other" ? -amount : amount;
    const category = view.categories.find((item) => item.id === categoryId);
    if (categoryId === READY_TO_ASSIGN) {
      if (budgetAmount < 0)
        fields.categoryId = "Choose a category for money leaving your budget.";
    } else if (!category || category.pairedAccountId || category.pairedLoanId)
      fields.categoryId =
        "Choose a category for money entering or leaving your budget.";
  }
  const shareInput = (
    share: DraftShare | null | undefined,
    total: number,
    field: DraftFieldKey,
  ) => {
    if (!share) return share;
    const amount = parseAmount(share.amount.trim());
    if (amount === undefined || amount > Math.abs(total))
      fields[field] = "Enter a share between $0 and the full line amount.";
    // A person added with this share may not be on screen yet; the
    // engine refuses an account that isn't a person's.
    if (!share.accountId) fields[field] = "Choose who this is for.";
    return { accountId: share.accountId, amount: amount ?? 0 };
  };
  const split = draft.lines.length > 0;
  const lines: {
    lineId: string;
    categoryId?: string;
    amount: number;
    counterpartyShare?: ReturnType<typeof shareInput>;
  }[] = [];
  if (split) {
    if (!entry?.fields.split)
      fields.categoryId = "Only a purchase or refund can be split.";
    for (const line of draft.lines) {
      const category = view.categories.find(
        (item) => item.id === line.categoryId,
      );
      const amount = draftAmount(line);
      const fullShare = Boolean(
        amount &&
        line.counterpartyShare &&
        parseAmount(line.counterpartyShare.amount) === Math.abs(amount),
      );
      if (
        (!category && !fullShare) ||
        category?.pairedAccountId ||
        category?.pairedLoanId ||
        category?.counterpartyAccountId
      )
        fields[lineField(line.lineId, "categoryId")] =
          "Choose a category for your part of it.";
      if (line.outflow.trim() && line.inflow.trim())
        fields[lineField(line.lineId, "outflow")] =
          "Enter an outflow or an inflow, not both.";
      else if (amount === undefined)
        fields[lineField(line.lineId, "outflow")] = amountProblem(
          readAmount(line.outflow.trim() || line.inflow.trim()),
        )!;
      else if (!amount)
        fields[lineField(line.lineId, "outflow")] = "Enter an amount.";
      else
        lines.push({
          lineId: line.lineId,
          categoryId: fullShare ? undefined : line.categoryId,
          amount,
          counterpartyShare: shareInput(
            line.counterpartyShare,
            amount,
            lineField(line.lineId, "counterpartyShare"),
          ),
        });
    }
    const remaining = splitRemaining(draft);
    if (
      lines.length === draft.lines.length &&
      !fields.outflow &&
      remaining !== undefined &&
      remaining !== 0
    )
      fields.remaining =
        "Split the whole amount: the lines must add up to the total.";
  } else if (
    !transfer &&
    entry?.fields.category !== "none" &&
    entry?.shape.kind !== "adjustment"
  ) {
    const category = view.categories.find((item) => item.id === categoryId);
    const missingCategory =
      !categoryId &&
      !(
        draft.counterpartyShare &&
        parseAmount(draft.counterpartyShare.amount) === (inflow || outflow)
      );
    if (categoryId === READY_TO_ASSIGN) {
      if (outflowText)
        fields.categoryId = "Choose a spending category for an outflow.";
      else if (!entry?.fields.readyToAssign)
        fields.categoryId =
          "Use a card payment or statement credit for card inflows.";
    } else if (missingCategory)
      fields.categoryId = "Choose a category for your part of it.";
    else if (
      categoryId &&
      (!category || category.pairedAccountId || category.pairedLoanId)
    )
      fields.categoryId = "Choose a spending category or Ready to Assign.";
    if (
      transaction?.categoryId &&
      !existingEntry?.fields.clearCategory &&
      (categoryId === READY_TO_ASSIGN || missingCategory)
    )
      fields.categoryId =
        "An existing category cannot be cleared. Choose a category.";
  }

  const counterpartyShare = shareInput(
    draft.counterpartyShare,
    amount,
    "counterpartyShare",
  );
  if (counterpartyShare && entry?.capabilities.share.mode === "none")
    fields.counterpartyShare = "Shares apply to purchases and refunds.";
  if (Object.keys(fields).length) throw new TransactionDraftError(fields);
  return {
    type: "transaction.upsert",
    ...(transfer
      ? {
          transferAccountId: draft.transferAccountId || undefined,
          loanId: draft.loanId || undefined,
          interest,
        }
      : {}),
    id: operationId,
    transactionId: transaction?.id ?? entityId,
    accountId: account!.id,
    date,
    payee,
    amount,
    categoryId: split
      ? undefined
      : boundary
        ? categoryId
        : draft.transferAccountId ||
            entry?.fields.category === "none" ||
            entry?.shape.kind === "adjustment" ||
            categoryId === READY_TO_ASSIGN
          ? undefined
          : categoryId || undefined,
    ...(split ? { lines } : { counterpartyShare }),
    recordedAt: new Date().toISOString(),
    status: draft.status,
    cleared: draft.cleared,
    // Empty clears a saved memo.
    memo: draft.memo.trim(),
    expenseMonth: expenseMonth || undefined,
    revision: transaction ? transaction.revision + 1 : undefined,
  };
}

// Cents from what a person typed, which may be a calculation. The field
// says which way the money goes, so a negative amount doesn't read.
function parseAmount(text: string) {
  const reading = readAmount(text);
  return reading.ok && reading.cents >= 0 ? reading.cents : undefined;
}

// Why the typed amount isn't allowed; adjustments may hold zero.
function amountProblem(reading: AmountReading, allowZero = false) {
  if (!reading.ok) return reading.message;
  if (reading.cents < 0 || (!allowZero && reading.cents === 0))
    return "Enter an amount above zero.";
}

export function paymentPayees(view: View, draft: TransactionDraft) {
  const account = view.accounts.find((item) => item.id === draft.accountId);
  if (!account) return [];
  return [
    ...directEntryAccounts(view.accounts)
      .filter((item) => item.id !== account.id)
      .map((other) => {
        const paymentFromCash =
          account.kind === "credit" && other.kind === "cash";
        const amount =
          draft.inflow || (!draft.outflow && paymentFromCash) ? 1 : -1;
        return {
          value: `account:${other.id}`,
          label: transferPayee(account, other, amount),
          inflow: amount > 0,
          accountId: other.id,
          loanId: "",
          needsCategory: transferNeedsCategory(account, other),
          categoryId: "",
        };
      }),
    ...(account.kind === "cash"
      ? view.budget.loans.map((loan) => ({
          value: `loan:${loan.id}`,
          label: `Payment to ${loan.name}`,
          inflow: false,
          accountId: "",
          loanId: loan.id,
          needsCategory: true,
          categoryId: loan.categoryId,
        }))
      : []),
  ];
}
