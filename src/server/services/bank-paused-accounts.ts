import { AccountingError, type Budget } from "~/domain/engine";
import { rowKeyParts, rowOwner, type ChangeSet } from "~/domain/rows";
import { migrateBankAccounts } from "./bank-account-migration";
import {
  bankAccountRowsSelection,
  withBankAccountSuccessors,
} from "./bank-account-rows";
import { readImportStates } from "./bank-import-rows";
import { bankInboxItems, readBankConnection } from "./banks/inbox";
import type { Database, OpenLedger } from "./household";
import type { BankAccount } from "~/server/integrations/plaid";

/**
 * Budget accounts whose bank feed is paused because the user archived or
 * excluded them. The feed itself stays linked, so the account keeps its
 * provider identity and restoring it resumes updates on the same account.
 */
export function pausedAccountIds(
  budget: Pick<Budget, "accounts"> | undefined,
): ReadonlySet<string> {
  return new Set(
    budget?.accounts.flatMap((account) =>
      account.inactive ? [account.id] : [],
    ),
  );
}

/** Provider accounts that feed a paused budget account, by provider id. */
export function pausedProviderAccounts(
  feeds: Readonly<Record<string, { accountId: string }>>,
  budget: Pick<Budget, "accounts"> | undefined,
): ReadonlySet<string> {
  const paused = pausedAccountIds(budget);
  return new Set(
    Object.entries(feeds).flatMap(([providerId, feed]) =>
      paused.has(feed.accountId) ? [providerId] : [],
    ),
  );
}

/**
 * The reported accounts with each paused one keeping the balances it had
 * when it was paused, including when the bank reports it under a new id.
 */
export function keepPausedBalances(
  reported: BankAccount[],
  previous: readonly BankAccount[],
  identities: readonly { from: string; to: string }[],
  paused: ReadonlySet<string>,
): BankAccount[] {
  return reported.map((account) => {
    if (!paused.has(account.accountId)) return account;
    const from =
      identities.find((identity) => identity.to === account.accountId)?.from ??
      account.accountId;
    const saved = previous.find((item) => item.accountId === from);
    return {
      ...account,
      currentBalance: saved?.currentBalance ?? null,
      availableBalance: saved?.availableBalance ?? null,
    };
  });
}

/**
 * Refuses a change that archives an account while bank activity for it still
 * waits in the inbox, whether the change is the archive itself or an undo
 * that puts it back. Pending activity is rejected as its own user action;
 * nothing here removes a recorded transaction.
 */
export async function ensureBankActivityReviewedBeforeArchiving(
  db: Database,
  { household, ledger }: Pick<OpenLedger, "household" | "ledger">,
  actorId: string,
  changeSet: ChangeSet,
) {
  const archived = new Set(
    changeSet.after.flatMap((row, index) => {
      const before = changeSet.before[index];
      return row.table === "account" &&
        rowOwner(row) === actorId &&
        row.data?.inactive === "archived" &&
        !(
          before?.table === "account" &&
          !before.deleted &&
          before.data?.inactive === "archived"
        )
        ? [rowKeyParts(row.id)[1]!]
        : [];
    }),
  );
  if (!archived.size) return;
  await migrateBankAccounts(db, actorId);
  const connections = await withBankAccountSuccessors(
    db,
    db.bankConnection.findMany({
      where: { clerkUserId: actorId },
      include: { bankAccounts: bankAccountRowsSelection },
    }),
  );
  const imports = readImportStates(household.rows, actorId);
  const reads = connections.map((connection) =>
    readBankConnection(connection, imports),
  );
  if (reads.some((read) => read.status === "maintenance"))
    throw new AccountingError(
      "Your bank activity can't be checked right now. Try archiving again in a few minutes.",
    );
  // An excluded account's inbox is hidden; archiving it still needs it clear.
  const budget = {
    ...ledger.budget,
    accounts: ledger.budget.accounts.map((account) => {
      if (!archived.has(account.id)) return account;
      const active = { ...account };
      delete active.inactive;
      return active;
    }),
  };
  const waiting = new Set(
    bankInboxItems(reads, budget).flatMap((item) =>
      item.accountId && archived.has(item.accountId) ? [item.accountId] : [],
    ),
  );
  const account = budget.accounts.find((item) => waiting.has(item.id));
  if (account)
    throw new AccountingError(
      `Review or reject the bank activity waiting for ${account.name} before archiving it.`,
    );
}
