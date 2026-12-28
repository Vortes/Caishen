import {
  type importStateSchema,
  connectionColumnSchema,
  decodeLegacyBankAccounts,
  migrateBankAccounts,
} from "../bank-account-migration";

import { type z } from "zod";
import {
  type ImportRowState,
  emptyState,
  readImportStates,
} from "../bank-import-rows";
import {
  type bankMappingsSchema as mappingsSchema,
  type OpeningIdIndex,
  bankImportEligibility,
  bankImportFingerprint as fingerprint,
} from "../bank-account-setup";
import type { Prisma } from "~/generated/prisma";
import {
  type BankConnectionStatus,
  bankConnectionStatusSchema,
} from "../bank-connection-status";
import {
  type BankAccountSuccessor,
  readBankAccountRows,
  bankAccountRowsSelection,
  withBankAccountSuccessors,
} from "../bank-account-rows";
import {
  reportUnreadable,
  zodIssues,
  CONNECTION_MAINTENANCE_MESSAGE,
  connectionMaintenance,
  budgetMaintenance,
} from "../stored-data";
import { jsonValue } from "../safety";
import { TRPCError } from "@trpc/server";
import { type Database, openHousehold } from "../household";
import { type Budget } from "~/domain/engine";
import {
  groupByAmount,
  pendingPaymentMatches,
  type ImportEligibility,
} from "~/domain/register-entry";
import {
  cardPaymentPairs,
  paymentHistory,
  unrecordedImports,
} from "../bank-card-payments";
import {
  quarantinedTransactions,
  quarantineFingerprint,
  quarantineMessage,
} from "../bank-quarantine";

export type ImportState = z.infer<typeof importStateSchema>;

export type ConnectionDetails = Omit<ImportState, keyof ImportRowState>;

export type Mappings = z.infer<typeof mappingsSchema>;

export type StoredConnection = {
  id: string;
  clerkUserId: string;
  imports: unknown;
  accountMappings: unknown;
  unavailableAccountIds?: string[];
  revokedAccountIds?: string[];
  status?: string;
  consentExpiresAt?: Date | null;
  lastSuccessfulUpdateAt?: Date | null;
  lastFailedUpdateAt?: Date | null;
  newAccountsAvailable?: boolean;
  bankAccounts?: Prisma.BankAccountGetPayload<{ include: { link: true } }>[];
  bankAccountSuccessors?: BankAccountSuccessor[];
};

/** The connection's status and what Plaid last reported about the Item. */
export interface ConnectionHealth {
  status: BankConnectionStatus;
  consentExpiresAt: Date | null;
  lastSuccessfulUpdateAt: Date | null;
  lastFailedUpdateAt: Date | null;
  newAccountsAvailable: boolean;
}

export type ReadConnection<C extends StoredConnection = StoredConnection> =
  | {
      status: "ready";
      connection: C;
      state: ImportState;
      mappings: Mappings;
      health: ConnectionHealth;
      importMappings: Mappings;
    }
  | { status: "maintenance"; connection: C };

/** Each connection's import state from rows (readImportStates). */
export type ImportStates = ReadonlyMap<string, ImportRowState | "unreadable">;

export function providerAccountProjection(connection: StoredConnection) {
  const rows = readBankAccountRows(connection);
  if (rows) return rows;
  // Unconverted malformed records stay under maintenance; valid empty rows
  // never borrow identities or links from the retired lists.
  if (!decodeLegacyBankAccounts(connection)) return undefined;
  return {
    accounts: [],
    mappings: {},
    importMappings: {},
    synchronizedAccountIds: [],
    unavailableAccountIds: [],
    revokedAccountIds: [],
  };
}
export function readConnectionColumn(
  connection: StoredConnection,
  providerRows = providerAccountProjection(connection),
) {
  if (!providerRows) return undefined;
  const stored = connection.imports;
  const result = connectionColumnSchema.safeParse(
    typeof stored === "object" && stored !== null
      ? {
          ...stored,
          accounts: providerRows.accounts,
          synchronizedAccountIds: providerRows.synchronizedAccountIds,
        }
      : stored,
  );
  if (result.success) return result.data;
  reportUnreadable(
    {
      record: "BankConnection.imports",
      connectionId: connection.id,
      userId: connection.clerkUserId,
    },
    [{ issues: zodIssues(result.error) }],
  );
}

function connectionDetails(column: ConnectionDetails) {
  const {
    accounts,
    institutionId,
    institutionName,
    transactionStatus,
    synchronizedAccountIds,
  } = column;
  return {
    ...(column.disconnectedAt ? { disconnectedAt: column.disconnectedAt } : {}),
    accounts,
    institutionId,
    institutionName,
    transactionStatus,
    synchronizedAccountIds,
  };
}

export function connectionMetadata(
  stored: unknown,
  details: ConnectionDetails,
) {
  const metadata =
    typeof stored === "object" && stored !== null
      ? Object.fromEntries(
          Object.entries(stored).filter(
            ([key]) => key !== "accounts" && key !== "synchronizedAccountIds",
          ),
        )
      : {};
  return jsonValue({
    ...metadata,
    institutionId: details.institutionId,
    institutionName: details.institutionName,
    transactionStatus: details.transactionStatus,
    ...(details.disconnectedAt
      ? { disconnectedAt: details.disconnectedAt }
      : {}),
  });
}

// A connection selected without its health columns reads as connected; one
// whose stored status this release does not know is under maintenance.
function connectionHealth(
  connection: StoredConnection,
): ConnectionHealth | undefined {
  const status =
    connection.status === undefined
      ? { success: true as const, data: "connected" as const }
      : bankConnectionStatusSchema.safeParse(connection.status);
  if (!status.success) {
    reportUnreadable(
      {
        record: "BankConnection.status",
        connectionId: connection.id,
        userId: connection.clerkUserId,
      },
      [{ issues: zodIssues(status.error) }],
    );
    return undefined;
  }
  return {
    status: status.data,
    consentExpiresAt: connection.consentExpiresAt ?? null,
    lastSuccessfulUpdateAt: connection.lastSuccessfulUpdateAt ?? null,
    lastFailedUpdateAt: connection.lastFailedUpdateAt ?? null,
    newAccountsAvailable: connection.newAccountsAvailable ?? false,
  };
}

// A connection whose saved details or import rows can't be read is left
// alone and shown as under maintenance; the budget and other connections
// still work.
export function readBankConnection<C extends StoredConnection>(
  connection: C,
  imports: ImportStates,
): ReadConnection<C> {
  try {
    const health = connectionHealth(connection);
    const providerRows = providerAccountProjection(connection);
    if (!providerRows) return { status: "maintenance", connection };
    const column = readConnectionColumn(connection, providerRows);
    const rows = imports.get(connection.id) ?? emptyState();
    return column && health && rows !== "unreadable"
      ? {
          status: "ready",
          connection: {
            ...connection,
            unavailableAccountIds: providerRows.unavailableAccountIds,
            revokedAccountIds: providerRows.revokedAccountIds,
          },
          state: { ...connectionDetails(column), ...rows },
          mappings: providerRows.mappings,
          health,
          importMappings: providerRows.importMappings,
        }
      : { status: "maintenance", connection };
  } catch (error) {
    if (error instanceof TRPCError && error.code === "SERVICE_UNAVAILABLE")
      return { status: "maintenance", connection };
    throw error;
  }
}

// A connection as the app shows it. One under maintenance shows its
// maintenance message and no accounts.
export function bankConnectionView(
  read: ReadConnection<
    StoredConnection & {
      itemId: string;
      lastSyncedAt: Date | null;
      lastAttemptAt: Date | null;
      error: string | null;
    }
  >,
) {
  const { id, itemId, lastSyncedAt, lastAttemptAt, error } = read.connection;
  const connection = { id, itemId, lastSyncedAt, lastAttemptAt };
  return read.status === "ready"
    ? {
        ...connection,
        ...read.health,
        error,
        accountMappings: read.mappings,
        ...(read.connection.unavailableAccountIds?.length
          ? { unavailableAccountIds: read.connection.unavailableAccountIds }
          : {}),
        ...(read.connection.revokedAccountIds?.length
          ? { revokedAccountIds: read.connection.revokedAccountIds }
          : {}),
        ...bankAccountDetails(read.state),
      }
    : {
        ...connection,
        status: "connected" as const,
        consentExpiresAt: null,
        lastSuccessfulUpdateAt: null,
        lastFailedUpdateAt: null,
        newAccountsAvailable: false,
        error: CONNECTION_MAINTENANCE_MESSAGE,
        accountMappings: {},
        ...bankAccountDetails({}),
      };
}

export function readyConnection<C extends StoredConnection>(
  connection: C,
  imports: ImportStates,
) {
  const read = readBankConnection(connection, imports);
  if (read.status === "maintenance") throw connectionMaintenance();
  return read;
}

export function bankAccountDetails(value: unknown) {
  return connectionDetails(connectionColumnSchema.parse(value));
}

export async function bankInbox(db: Database, userId: string) {
  return (await bankInboxSnapshot(db, userId)).items;
}

export async function bankInboxSnapshot(db: Database, userId: string) {
  await migrateBankAccounts(db, userId, { reportUnreadable: false });
  const [connections, opened] = await Promise.all([
    withBankAccountSuccessors(
      db,
      db.bankConnection.findMany({
        omit: { encryptedToken: true },
        include: { bankAccounts: bankAccountRowsSelection },
        where: { clerkUserId: userId },
      }),
    ),
    openHousehold(db, userId),
  ]);
  const ledger = opened?.ledger;
  if (ledger && ledger.status !== "ready") throw budgetMaintenance();
  const imports = opened
    ? readImportStates(opened.household.rows, userId)
    : new Map<string, never>();
  return {
    budget: ledger?.budget,
    items: bankInboxItems(
      connections.map((connection) => readBankConnection(connection, imports)),
      ledger?.budget,
    ),
    // Freshness includes unreadable and terminal connections, even without items.
    syncTimes: connections.map(({ lastSyncedAt }) => lastSyncedAt),
  };
}

// Bank activity waiting for review, from connections that could be read.
export function bankInboxItems(
  connections: ReadConnection[],
  budget: Budget | undefined,
) {
  const transactions = new Map(
    budget?.transactions.map((transaction) => [transaction.id, transaction]),
  );
  const categories = new Map(
    budget?.categories.map((category) => [category.id, category.name]),
  );
  const cardPayments = budget
    ? pendingCardPayments(connections, budget)
    : new Map<string, string>();
  const openingIds: OpeningIdIndex = new Map();
  const items = connections.flatMap((read) => {
    if (read.status === "maintenance") return [];
    const { connection, state, importMappings } = read;
    const imports = state.records.flatMap((record) => {
      const mapping = importMappings[record.current.providerAccountId];
      if (!mapping) return [];
      const eligibility = bankImportEligibility(mapping, record, openingIds);
      if (
        eligibility !== "eligible" &&
        eligibility !== "opening_snapshot_changed"
      )
        return [];
      const resolution = state.resolved[record.id];
      const current = fingerprint(record);
      if (
        resolution?.fingerprint === current ||
        (record.removed &&
          eligibility === "eligible" &&
          record.matchStatus === "confirmed" &&
          !resolution?.transactionId)
      )
        return [];
      const loanId = budget?.loans.find(
        (loan) => loan.id === mapping.accountId,
      )?.id;
      const transactionId = resolution?.transactionId;
      const cardPaymentAccountId = cardPayments.get(
        `${connection.id}\u0000${record.id}`,
      );
      const transaction = transactionId
        ? transactions.get(transactionId)
        : undefined;
      const categoryId = transaction
        ? transaction.categoryId
        : record.categoryId;
      const category: { categoryName?: string | null } = {
        categoryName: categoryId ? (categories.get(categoryId) ?? null) : null,
      };
      const itemEligibility: ImportEligibility = loanId
        ? "loan_activity"
        : eligibility;
      return {
        ...category,
        categoryId,
        transactionId,
        fingerprint: current,
        connectionId: connection.id,
        logicalId: record.id,
        providerAccountId: record.current.providerAccountId,
        accountId: loanId ? null : (mapping.accountId ?? null),
        ...(loanId ? { loanId } : {}),
        // The account on the other side of the card payment this import
        // becomes once its pending side posts.
        ...(cardPaymentAccountId ? { cardPaymentAccountId } : {}),
        date: record.current.date,
        payee: record.current.merchantName ?? record.current.name,
        amount: -record.current.amountCents,
        pending: record.current.pending,
        removed: record.removed,
        needsMatchReview: record.matchStatus === "needs_review",
        eligibility: itemEligibility,
        error: state.errors[record.id] ?? null,
        history: record.history,
        reviewEvidence: state.reviews[record.id] ?? [],
        quarantined: false,
      };
    });
    const quarantined = quarantinedTransactions(state.reviews).flatMap(
      (review) => {
        const { transaction } = review;
        const mapping = importMappings[transaction.providerAccountId];
        if (!mapping) return [];
        const current = quarantineFingerprint(transaction);
        if (
          state.resolved[review.logicalTransactionId]?.fingerprint === current
        )
          return [];
        const loanId = budget?.loans.find(
          (loan) => loan.id === mapping.accountId,
        )?.id;
        const eligibility: ImportEligibility = loanId
          ? "loan_activity"
          : "eligible";
        return {
          categoryName: null,
          categoryId: null,
          transactionId: undefined,
          fingerprint: current,
          connectionId: connection.id,
          logicalId: review.logicalTransactionId,
          providerAccountId: transaction.providerAccountId,
          accountId: loanId ? null : (mapping.accountId ?? null),
          ...(loanId ? { loanId } : {}),
          date: transaction.date ?? review.receivedOn,
          payee: transaction.name ?? "Unreadable bank transaction",
          // Budgets hold US dollars only; the bank's amount is in the message.
          amount: 0,
          pending: transaction.pending,
          removed: false,
          cardPaymentAccountId: undefined,
          needsMatchReview: false,
          eligibility,
          error: quarantineMessage(transaction),
          history: [],
          reviewEvidence: [review],
          quarantined: true,
        };
      },
    );
    return [...imports, ...quarantined];
  });
  // A pending import matched with the card payment already recorded for it.
  const matches = budget ? pendingPaymentMatches(budget, items) : undefined;
  return items.map(
    (item): (typeof items)[number] & { matchedTransactionId?: string } => {
      const matchedTransactionId = matches?.get(item);
      return matchedTransactionId ? { ...item, matchedTransactionId } : item;
    },
  );
}

// The card payments that will be recorded once their pending side posts, by
// each side's import key: the account on the other side.
function pendingCardPayments(connections: ReadConnection[], budget: Budget) {
  const ready = connections.flatMap((read) =>
    read.status === "ready" ? [read] : [],
  );
  const { destinationsOf, manualMatch } = paymentHistory(
    budget,
    ready.map((read) => read.state),
  );
  let byAmount: Map<number, Budget["transactions"]> | undefined;
  const pairs = cardPaymentPairs(
    ready.flatMap((read) => unrecordedImports(read, budget, { pending: true })),
    destinationsOf,
    (candidate) => {
      byAmount ??= groupByAmount(budget.transactions);
      return (
        byAmount
          .get(candidate.amount)
          ?.some((transaction) => manualMatch(transaction, candidate)) ?? false
      );
    },
  );
  return new Map(
    pairs
      .filter(([cash, card]) =>
        [cash, card].some((side) => side.record.current.pending),
      )
      .flatMap(([cash, card]) => [
        [cash.key, card.accountId],
        [card.key, cash.accountId],
      ]),
  );
}

export function mappings(connection: StoredConnection): Mappings {
  const rows = providerAccountProjection(connection);
  if (!rows) throw connectionMaintenance();
  return rows.mappings;
}
