import type { Budget, Transaction } from "./engine";
import {
  importEligibilityIssue,
  matchesManualImport,
  type ImportEligibility,
} from "./register-entry";

export const reviewImportsBeforeReconciliation =
  "Review imported bank activity before reconciling this account so it is not counted again as an adjustment.";

export type BalanceImport = {
  eligibility: ImportEligibility;
  accountId: string | null;
  transactionId?: string;
  date: string;
  amount: number;
  pending: boolean;
  removed: boolean;
  needsMatchReview: boolean;
  error: string | null;
  quarantined: boolean;
  history: readonly {
    before: { providerTransactionId: string } | null;
    after: { providerTransactionId: string } | null;
  }[];
};

// Eligible bank activity can affect an account before its purpose is decided.
// Opening history in review must not count a second time.
export function balanceImports(
  budget: Pick<Budget, "accounts" | "transactions">,
  imports: readonly BalanceImport[],
  cutoff: string,
) {
  const candidates = imports.filter((item) => {
    const account = budget.accounts.find(({ id }) => id === item.accountId);
    return (
      (account?.kind === "cash" || account?.kind === "credit") &&
      !importEligibilityIssue(item.eligibility) &&
      !item.transactionId &&
      !item.removed &&
      !item.pending &&
      !item.needsMatchReview &&
      !item.quarantined &&
      !item.error &&
      item.date <= cutoff
    );
  });
  if (!candidates.length || !budget.transactions.length) return candidates;

  // Only index accounts, provider IDs and amounts that could affect these balances.
  const byAccount = new Map<
    string | null,
    { providerIds: Map<string, boolean>; manual: Map<number, Transaction[]> }
  >();
  for (const item of candidates) {
    let account = byAccount.get(item.accountId);
    if (!account) {
      account = { providerIds: new Map(), manual: new Map() };
      byAccount.set(item.accountId, account);
    }
    for (const { before, after } of item.history) {
      if (before) account.providerIds.set(before.providerTransactionId, false);
      if (after) account.providerIds.set(after.providerTransactionId, false);
    }
    if (!account.manual.has(item.amount)) account.manual.set(item.amount, []);
  }

  // A single import can stop at the first match without collecting transactions.
  if (candidates.length === 1) {
    const item = candidates[0]!;
    const { providerIds } = byAccount.get(item.accountId)!;
    const recorded = budget.transactions.some(
      (transaction) =>
        transaction.accountId === item.accountId &&
        ((transaction.providerId !== undefined &&
          providerIds.has(transaction.providerId)) ||
          matchesManualImport(transaction, item)),
    );
    return recorded ? [] : candidates;
  }

  for (const transaction of budget.transactions) {
    const account = byAccount.get(transaction.accountId);
    if (!account) continue;
    // Even a removed transaction still identifies recorded bank activity.
    if (
      transaction.providerId !== undefined &&
      account.providerIds.has(transaction.providerId)
    )
      account.providerIds.set(transaction.providerId, true);
    if (!transaction.removed && !transaction.providerId)
      account.manual.get(transaction.amount)?.push(transaction);
  }

  // Repeated amounts can span years. Search by date within each amount
  // and let matchesManualImport decide whether the date is close enough.
  for (const { manual } of byAccount.values()) {
    for (const entries of manual.values()) {
      if (entries.length > 1)
        entries.sort((a, b) =>
          a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
        );
    }
  }

  return candidates.filter((item) => {
    const { providerIds, manual } = byAccount.get(item.accountId)!;
    for (const { before, after } of item.history) {
      if (before && providerIds.get(before.providerTransactionId)) return false;
      if (after && providerIds.get(after.providerTransactionId)) return false;
    }
    const entries = manual.get(item.amount)!;
    let low = 0;
    let high = entries.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const transaction = entries[mid]!;
      if (matchesManualImport(transaction, item)) return false;
      if (transaction.date < item.date) low = mid + 1;
      else high = mid;
    }
    return true;
  });
}
