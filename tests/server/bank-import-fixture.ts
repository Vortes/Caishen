import type { ShellSource } from "../../src/components/app-shell/model";

export function bankImport(
  patch: Partial<ShellSource["imports"][number]> = {},
): ShellSource["imports"][number] {
  return {
    connectionId: "connection",
    logicalId: "import",
    fingerprint: "a".repeat(64),
    providerAccountId: "provider-checking",
    accountId: "checking",
    transactionId: undefined,
    categoryId: null,
    date: "2026-10-20",
    payee: "New merchant",
    amount: -2_000,
    pending: false,
    removed: false,
    needsMatchReview: false,
    error: null,
    history: [
      {
        kind: "added",
        before: null,
        after: {
          provider: "plaid",
          providerTransactionId: "provider-purchase",
          providerAccountId: "provider-checking",
          pendingTransactionId: null,
          amountCents: 2_000,
          currency: "USD",
          date: "2026-10-20",
          authorizedDate: null,
          name: "New merchant",
          merchantName: null,
          pending: false,
        },
      },
    ],
    reviewEvidence: [],
    quarantined: false,
    eligibility: "eligible",
    ...patch,
  };
}
