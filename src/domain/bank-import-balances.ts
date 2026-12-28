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
  const candidates = imports.filter((item) => {
    if (item.pending || item.date > cutoff || !isWaitingImport(item))
      return false;
    const account = budget.accounts.find(({ id }) => id === item.accountId);
    return account?.kind === "cash" || account?.kind === "credit";
  });
  if (!candidates.length || !budget.transactions.length) return candidates;

  function add<Key>(
    index: Map<Key, BalanceImport[]>,
    key: Key,
    item: BalanceImport,
  ) {
    const entries = index.get(key);
    if (entries) entries.push(item);
    else index.set(key, [item]);
  }

  const byAccount = new Map<
    string | null,
    {
      byProviderId: Map<string, BalanceImport[]>;
      byAmount: Map<number, BalanceImport[]>;
    }
  >();
  for (const item of candidates) {
    let index = byAccount.get(item.accountId);
    if (!index) {
      index = { byProviderId: new Map(), byAmount: new Map() };
      byAccount.set(item.accountId, index);
    }
    add(index.byAmount, item.amount, item);
    for (const { before, after } of item.history) {
      if (before) add(index.byProviderId, before.providerTransactionId, item);
      if (after) add(index.byProviderId, after.providerTransactionId, item);
    }
  }

  const recorded = new Set<BalanceImport>();
  for (const transaction of budget.transactions) {
    const index = byAccount.get(transaction.accountId);
    if (!index) continue;
    // Removed transactions still identify bank activity by provider ID.
    if (transaction.providerId !== undefined) {
      for (const item of index.byProviderId.get(transaction.providerId) ?? [])
        recorded.add(item);
    }
    for (const item of index.byAmount.get(transaction.amount) ?? []) {
      if (!recorded.has(item) && matchesManualImport(transaction, item))
        recorded.add(item);
    }
    if (recorded.size === candidates.length) return [];
  }
  return candidates.filter((item) => !recorded.has(item));
}
