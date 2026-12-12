import { isCleared, isPending } from "./cleared";
import { counterpartyLines } from "./counterparty";
import type { Account, Budget, Category, Transaction } from "./engine";
import { isTransfer, transferCounterparts } from "./transfers";
import type { ChangeSet } from "./rows";
import { isPersonalLedger, type AccountingState } from "./shared-ledger";

// An account's lifecycle. An active account takes new activity. An archived
// one is closed: its history, transfers, shares and spending stay as they
// were, and it takes no more activity. An excluded one keeps its register,
// but none of its activity counts in the budget: not in cash, Ready to
// Assign, categories or spending. Both are read-only until restored.
export type AccountStatus = "active" | "archived" | "excluded";
export type InactiveStatus = Exclude<AccountStatus, "active">;

export const accountStatus = (
  account: Pick<Account, "inactive">,
): AccountStatus => account.inactive ?? "active";

/** Why an inactive account's records can't change. */
export const inactiveAccountMessage = (
  account: Pick<Account, "name" | "inactive">,
) =>
  `${account.name} is ${accountStatus(account)}, so its activity can't change. Restore it first`;

const verbs: Record<AccountStatus, string> = {
  active: "restoring",
  archived: "archiving",
  excluded: "excluding",
};

/**
 * Why an account can't change to the status, whatever its transactions: a
 * person's account, one already in it, or one that is inactive another way,
 * which is restored first. Restoring changes nothing but the status.
 */
export function statusChangeIssue(
  account: Pick<Account, "name" | "kind" | "inactive">,
  status: AccountStatus,
  extras: { adjustment: boolean; movePayment: boolean },
): string | null {
  if (!["cash", "credit", "tracking"].includes(account.kind))
    return "Only cash, credit card and tracking accounts can be archived or excluded";
  const current = accountStatus(account);
  if (current === status) return `${account.name} is already ${status}`;
  if (status === "active")
    return extras.adjustment || extras.movePayment
      ? "Restoring an account changes nothing else"
      : null;
  if (current !== "active")
    return `Restore ${account.name} before ${verbs[status]} it`;
  if (status === "excluded" && extras.adjustment)
    return "Excluding keeps the account's balance as recorded";
  return null;
}

export type AccountStatusBlocker = { transactionId: string; reason: string };

type BlockerBudget = Pick<Budget, "transactions" | "accounts" | "loans">;

/**
 * The recorded transactions that keep an account from changing to the
 * status, each with what the user has to resolve. Archiving waits for
 * activity the bank hasn't finished or the user hasn't approved. Excluding
 * waits for every link to another record, since taking the account out of
 * the budget would change that record's numbers too. Unlinked entries can
 * wait for review until restoration. The bank connection checks imports
 * that have not been recorded yet.
 */
export function accountStatusBlockers(
  budget: BlockerBudget,
  accountId: string,
  status: AccountStatus,
): AccountStatusBlocker[] {
  if (status === "active") return [];
  const reasonFor = status === "archived" ? unfinished : link(budget);
  return budget.transactions.flatMap((transaction) => {
    if (transaction.removed || transaction.accountId !== accountId) return [];
    const reason = reasonFor(transaction);
    return reason ? [{ transactionId: transaction.id, reason }] : [];
  });
}

// What archiving waits for on one of the account's transactions.
function unfinished(transaction: Transaction): string | null {
  if (isPending(transaction)) return "Still pending at the bank";
  if (!isCleared(transaction)) return "Not cleared yet";
  if (!transaction.reviewed) return "Not approved yet";
  return null;
}

// The other record one of the account's transactions is linked to.
const link =
  (budget: BlockerBudget) =>
  (transaction: Transaction): string | null => {
    const name = (id: string | undefined) =>
      budget.accounts.find((account) => account.id === id)?.name;
    if (transaction.partnerSettlementId)
      return `Settlement with ${name(transaction.linkedCounterpartyAccountId) ?? "your partner"}`;
    if (isTransfer(transaction)) {
      const other =
        name(transferCounterparts(budget, transaction)[0]?.accountId) ??
        "another account";
      return transaction.kind === "card-payment"
        ? `Card payment ${transaction.amount < 0 ? "to" : "from"} ${other}`
        : `Transfer with ${other}`;
    }
    if (transaction.kind === "loan-payment") {
      const loan = budget.loans.find((item) =>
        item.payments.some((payment) => payment.id === transaction.linkedId),
      );
      return `Payment to ${loan?.name ?? "a loan"}`;
    }
    if (transaction.linkedCounterpartyAccountId)
      return `Repayment from ${name(transaction.linkedCounterpartyAccountId) ?? "a person"}`;
    const share = counterpartyLines(transaction).find(
      (line) => line.counterpartyShare,
    )?.counterpartyShare;
    if (share) return `Shared with ${name(share.accountId) ?? "a person"}`;
    return null;
  };

/** The refusal for an account whose transactions block the status. */
export function statusBlockersIssue(
  budget: BlockerBudget,
  account: Pick<Account, "id" | "name">,
  status: AccountStatus,
): string | null {
  const count = accountStatusBlockers(budget, account.id, status).length;
  if (!count) return null;
  return `Resolve ${count === 1 ? "1 transaction" : `${count} transactions`} in ${account.name} before ${verbs[status]} it`;
}

/**
 * Why a revert can't restore its rows: one is a transaction, or part of
 * one, of an account that stays inactive afterwards. Undoing the status
 * change itself restores the account, so it passes.
 */
export function inactiveRevertIssue(
  state: AccountingState,
  changeSet: ChangeSet,
): string | null {
  const budgetOf = (userId: string) =>
    isPersonalLedger(state)
      ? state.budget.userId === userId
        ? state.budget
        : undefined
      : state.budgets[userId];
  // An account whose row the revert restores was active before it unless
  // its replaced row says otherwise: redoing an archive writes the closing
  // adjustment as the archive did.
  const replaced = new Map(
    changeSet.before.flatMap((row) =>
      row.table === "account" && row.data
        ? [[`${row.data.userId} ${row.data.id}`, row]]
        : [],
    ),
  );
  const wasInactive = (userId: string, accountId: string) => {
    const row = replaced.get(`${userId} ${accountId}`);
    return (
      !row ||
      (!row.deleted && row.table === "account" && Boolean(row.data?.inactive))
    );
  };
  // Undoing a restore can make an account inactive again after newer
  // activity. The resulting ledger must still be safe to leave inactive.
  for (const row of changeSet.after) {
    if (row.table !== "account" || row.deleted || !row.data?.inactive) continue;
    const account = row.data;
    if (wasInactive(account.userId, account.id)) continue;
    const budget = budgetOf(account.userId);
    if (!budget) continue;
    const blocked = statusBlockersIssue(budget, account, row.data.inactive);
    if (blocked) return blocked;
    if (account.inactive === "archived") {
      const balance = budget.transactions.reduce(
        (sum, item) =>
          item.accountId === account.id && !item.removed
            ? sum + item.amount
            : sum,
        0,
      );
      if (balance) return archiveAdjustmentIssue(account, balance, {});
    }
  }
  for (const row of [...changeSet.before, ...changeSet.after]) {
    let budget: Budget | undefined;
    let accountId: string | undefined;
    if (row.table === "transaction" && row.data) {
      budget = budgetOf(row.data.userId);
      accountId = row.data.accountId;
    } else if (
      (row.table === "transactionLine" || row.table === "transactionHistory") &&
      row.data
    ) {
      const { transactionId } = row.data;
      budget = budgetOf(row.data.userId);
      accountId = budget?.transactions.find(
        (transaction) => transaction.id === transactionId,
      )?.accountId;
    }
    const account = budget?.accounts.find((item) => item.id === accountId);
    if (account?.inactive && wasInactive(budget!.userId, account.id))
      return inactiveAccountMessage(account);
  }
  return null;
}

/** Cents as dollars for a message, such as -$1,234.50. */
export function dollars(cents: number): string {
  const amount = (Math.abs(cents) / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${cents < 0 ? "-" : ""}$${amount}`;
}

/**
 * What archiving needs to zero the account: the signed adjustment the
 * command must name, checked against the balance now so a stale amount is
 * refused rather than leaving money behind.
 */
export function archiveAdjustmentIssue(
  account: Pick<Account, "name">,
  balance: number,
  adjustment: { id?: string; amount?: number },
): string | null {
  if ((adjustment.id === undefined) !== (adjustment.amount === undefined))
    return "A balance adjustment needs both its id and its amount";
  if (adjustment.amount === undefined)
    return balance
      ? `${account.name} still holds ${dollars(balance)}. Archive it with a balance adjustment of ${dollars(-balance)}`
      : null;
  return adjustment.amount === -balance && balance
    ? null
    : `${account.name} now holds ${dollars(balance)}. Review the balance adjustment before archiving it`;
}

/**
 * Whether an account's activity counts in the budget: everything but an
 * excluded account, whose register is kept apart from cash, Ready to
 * Assign, categories and spending.
 */
export const countsInBudget = (account: Pick<Account, "inactive">) =>
  account.inactive !== "excluded";

/**
 * Whether a category pays an archived or excluded card: its target asks
 * for nothing and the plan leaves it out once it's empty. Money can still
 * be assigned to it, such as to cover its overspending.
 */
export const paymentPaused = (
  budget: Pick<Budget, "accounts">,
  category: Pick<Category, "pairedAccountId">,
) =>
  budget.accounts.some(
    (account) => account.id === category.pairedAccountId && account.inactive,
  );
