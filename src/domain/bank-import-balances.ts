import type { Budget } from "./engine";
import {
  isWaitingImport,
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
  return imports.filter((item) => {
    if (item.pending || item.date > cutoff || !isWaitingImport(item))
      return false;
    const account = budget.accounts.find(({ id }) => id === item.accountId);
    if (account?.kind !== "cash" && account?.kind !== "credit") return false;
    const providerIds = new Set(
      item.history.flatMap((entry) => [
        entry.before?.providerTransactionId,
        entry.after?.providerTransactionId,
      ]),
    );
    return !budget.transactions.some(
      (transaction) =>
        transaction.accountId === item.accountId &&
        ((transaction.providerId !== undefined &&
          providerIds.has(transaction.providerId)) ||
          matchesManualImport(transaction, item)),
    );
  });
}
