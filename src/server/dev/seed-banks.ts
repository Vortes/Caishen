import { projectBook } from "~/domain/engine";
import type { Prisma } from "~/generated/prisma";
import type {
  ImportedTransaction,
  StoredImport,
} from "~/server/integrations/transactions";
import { bankImportFingerprint } from "~/server/services/bank-account-setup";
import type { ImportRowState } from "~/server/services/bank-import-rows";
import {
  developmentSeedPendingPayment,
  type DevelopmentSeed,
} from "./seed-scenarios";

export const developmentSeedBankCredential =
  "development-seed:no-bank-credential";

export function isDevelopmentSeedBank(connection: {
  id: string;
  encryptedToken: string;
}) {
  const workspaceId = /^(dev-seed-v1-[a-f0-9]{24}):bank:/.exec(
    connection.id,
  )?.[1];
  return (
    process.env.NODE_ENV !== "production" &&
    process.env.VERCEL_ENV !== "production" &&
    connection.encryptedToken === developmentSeedBankCredential &&
    !!workspaceId &&
    developmentSeedConnectionIds(workspaceId).includes(connection.id)
  );
}

const institutions = [
  { name: "Chase", accounts: ["checking"] },
  { name: "Discover", accounts: ["savings", "discover"] },
  { name: "American Express", accounts: ["amex"] },
] as const;

const connectionIdFor = (workspaceId: string, index: number) =>
  `${workspaceId}:bank:${index}`;

export const developmentSeedConnectionIds = (workspaceId: string) =>
  Array.from({ length: 2 * institutions.length }, (_, index) =>
    connectionIdFor(workspaceId, index),
  );

function storedImport(
  connectionId: string,
  current: ImportedTransaction,
): StoredImport {
  return {
    id: `${connectionId}:${current.providerTransactionId}`,
    namespace: connectionId,
    providerTransactionIds: [current.providerTransactionId],
    current,
    categoryId: null,
    removed: false,
    matchStatus: "confirmed",
    history: [{ kind: "added", before: null, after: current }],
  };
}

export function buildDevelopmentSeedBanks(
  seed: DevelopmentSeed,
  workspaceId: string,
) {
  if (seed.scenario === "simple") return [];
  const at = new Date(`${seed.asOf}T20:00:00.000Z`);
  return Object.values(seed.book.budgets).flatMap((budget) => {
    const person = budget.userId === seed.userId ? 0 : 1;
    const view = projectBook(seed.book, budget.userId, seed.month);
    return institutions.map((institution, index) => {
      const connectionId = connectionIdFor(
        workspaceId,
        person * institutions.length + index,
      );
      const imports: ImportRowState = {
        records: [],
        resolved: {},
        errors: {},
        reviews: {},
      };
      const accounts: Prisma.BankAccountCreateWithoutConnectionInput[] =
        institution.accounts.map((accountId, accountIndex) => {
          const account = view.accounts.find(
            (account) => account.id === accountId,
          )!;
          const providerAccountId = `${connectionId}:${accountId}`;
          const transaction = budget.transactions.find(
            (transaction) =>
              transaction.accountId === accountId &&
              !transaction.removed &&
              transaction.kind === "purchase",
          );
          if (transaction) {
            const record = storedImport(connectionId, {
              provider: "plaid",
              providerTransactionId: `booked-${transaction.id}`,
              providerAccountId,
              pendingTransactionId: null,
              amountCents: -transaction.amount,
              currency: "USD",
              date: transaction.date,
              authorizedDate: null,
              name: transaction.payee,
              merchantName: transaction.payee,
              pending: transaction.status === "pending",
            });
            imports.records.push(record);
            imports.resolved[record.id] = {
              fingerprint: bankImportFingerprint(record),
              transactionId: transaction.id,
            };
          }
          return {
            id: providerAccountId,
            providerAccountId,
            persistentAccountId: `persistent:${providerAccountId}`,
            name: account.name,
            officialName: account.name,
            mask: `${person + 1}${index + 1}${accountIndex + 1}0`,
            type: account.kind === "credit" ? "credit" : "depository",
            subtype: account.kind === "credit" ? "credit card" : accountId,
            currency: "USD",
            currentBalance:
              (account.kind === "credit" ? -account.cleared : account.cleared) /
              100,
            availableBalance:
              account.kind === "credit" ? null : account.cleared / 100,
            balancesAsOf: at,
            status: accountId === "discover" ? "unavailable" : "shared",
            historyComplete: true,
            link: {
              create: {
                workspaceId,
                userId: budget.userId,
                accountId,
                startDate: account.date,
                openingSnapshot: { postedImportIds: [], fingerprints: {} },
              },
            },
          };
        });
      const payment = budget.transactions.find(
        (transaction) =>
          !transaction.removed &&
          transaction.providerId === developmentSeedPendingPayment.providerId,
      );
      if (payment && institution.accounts.some((id) => id === "amex")) {
        const record = storedImport(connectionId, {
          provider: "plaid",
          providerTransactionId: developmentSeedPendingPayment.providerId,
          providerAccountId: `${connectionId}:amex`,
          pendingTransactionId: null,
          amountCents: -payment.amount,
          currency: "USD",
          date: payment.date,
          authorizedDate: payment.date,
          name: payment.payee,
          merchantName: null,
          pending: false,
        });
        imports.records.push(record);
        imports.resolved[record.id] = {
          fingerprint: bankImportFingerprint(record),
          transactionId: payment.id,
        };
      }
      if (payment && institution.accounts.some((id) => id === "checking"))
        imports.records.push(
          storedImport(connectionId, {
            provider: "plaid",
            providerTransactionId: "amex-autopay-pending-debit",
            providerAccountId: `${connectionId}:checking`,
            pendingTransactionId: null,
            amountCents: payment.amount,
            currency: "USD",
            date: payment.date,
            authorizedDate: payment.date,
            name: "ORIG CO NAME:AMERICAN EXPRESS CO ENTRY DESCR:ACH PMT SEC:WEB IND ID:A2442 ORIG ID:9493560001",
            merchantName: null,
            pending: true,
          }),
        );
      if (index === 0) {
        accounts.push({
          id: `${connectionId}:new-card`,
          providerAccountId: `${connectionId}:new-card`,
          name: "Demo · Chase Freedom",
          officialName: "Demo · Chase Freedom",
          mask: "4321",
          type: "credit",
          subtype: "credit card",
          currency: "USD",
          currentBalance: 125,
          balancesAsOf: at,
          historyComplete: true,
        });
        const record = storedImport(connectionId, {
          provider: "plaid",
          providerTransactionId: "possible-duplicate-payment",
          providerAccountId: `${connectionId}:checking`,
          pendingTransactionId: null,
          amountCents: 30000,
          currency: "USD",
          date: seed.asOf,
          authorizedDate: null,
          name: "Demo · possible duplicate payment",
          merchantName: null,
          pending: false,
        });
        record.matchStatus = "needs_review";
        imports.records.push(record);
        imports.errors[record.id] =
          "Check whether this matches the credit card payment already in your register.";
      }
      // A card payment whose checking side is still pending: both sides
      // wait in the register as the payment until the checking side posts.
      if (person === 0 && (index === 0 || index === 2)) {
        const record = storedImport(connectionId, {
          provider: "plaid",
          providerTransactionId:
            index === 0 ? "pending-card-payment" : "card-payment-received",
          providerAccountId: `${connectionId}:${index === 0 ? "checking" : "amex"}`,
          pendingTransactionId: null,
          amountCents: index === 0 ? 41237 : -41237,
          currency: "USD",
          date: seed.asOf,
          authorizedDate: null,
          name:
            index === 0
              ? "AMERICAN EXPRESS CARD ACH PPD ID: 2005032111"
              : "Payment - American Express Thank You",
          merchantName: null,
          pending: index === 0,
        });
        imports.records.push(record);
      }
      const data = {
        id: connectionId,
        clerkUserId: budget.userId,
        itemId: `${connectionId}:item`,
        encryptedToken: developmentSeedBankCredential,
        status: index === 2 ? "login_required" : "connected",
        error:
          index === 2 ? "Demo · this bank needs you to sign in again." : null,
        newAccountsAvailable: index === 0,
        lastSyncedAt: at,
        lastSuccessfulUpdateAt: at,
        imports: {
          institutionId: `dev-seed:${index}`,
          institutionName: `Demo · ${institution.name}`,
          transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
        },
        bankAccounts: { create: accounts },
      } satisfies Prisma.BankConnectionUncheckedCreateInput;
      return { data, imports };
    });
  });
}
