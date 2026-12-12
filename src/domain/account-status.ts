import { isCleared } from "./cleared";
import type { Account, Budget } from "./engine";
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
  return null;
}

export type AccountStatusBlocker = { transactionId: string; reason: string };

/**
 * The recorded transactions that keep an account from changing to the
 * status, each with what the user has to resolve. Archiving waits for
 * activity the bank hasn't finished or the user hasn't approved. Bank
 * imports not yet recorded are the bank connection's to check.
 */
export function accountStatusBlockers(
  budget: Pick<Budget, "transactions">,
  accountId: string,
  status: AccountStatus,
): AccountStatusBlocker[] {
  if (status !== "archived") return [];
  return budget.transactions.flatMap((transaction) => {
    if (transaction.removed || transaction.accountId !== accountId) return [];
    const reason =
      transaction.status === "pending"
        ? "Still pending at the bank"
        : !isCleared(transaction)
          ? "Not cleared yet"
          : !transaction.reviewed
            ? "Not approved yet"
            : null;
    return reason ? [{ transactionId: transaction.id, reason }] : [];
  });
}

/** The refusal for an account whose transactions block the status. */
export function statusBlockersIssue(
  budget: Pick<Budget, "transactions">,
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
