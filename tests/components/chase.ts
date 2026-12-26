import type { State } from "~/components/budget/types";

type Connection = State["connections"][number];

// Chase with its checking account already in the budget, so a finished
// connection has nothing left to add.
export function chase(overrides: Partial<Connection> = {}): Connection {
  return {
    id: "chase",
    itemId: "chase-item",
    institutionId: "ins-chase",
    institutionName: "Chase",
    error: null,
    lastSyncedAt: new Date("2026-10-20T12:00:00Z"),
    lastAttemptAt: new Date("2026-10-20T12:00:00Z"),
    status: "connected",
    consentExpiresAt: null,
    lastSuccessfulUpdateAt: new Date("2026-10-20T12:00:00Z"),
    lastFailedUpdateAt: null,
    newAccountsAvailable: false,
    transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
    synchronizedAccountIds: ["provider-checking"],
    accountMappings: {
      "provider-checking": { accountId: "checking", startDate: "2026-10-01" },
    },
    accounts: [
      {
        accountId: "provider-checking",
        name: "Chase checking",
        officialName: null,
        mask: "1234",
        type: "depository",
        subtype: "checking",
        currentBalance: 1000,
        availableBalance: 1000,
        currency: "USD",
      },
    ],
    ...overrides,
  };
}
