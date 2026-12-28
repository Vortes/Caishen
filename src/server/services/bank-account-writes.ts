import type { BankMapping } from "./bank-account-setup";
import { jsonValue } from "./safety";
import { Prisma } from "~/generated/prisma";
import type { BankAccount } from "~/server/integrations/plaid";
import { lockBankConnections } from "./bank-account-rows";

/**
 * Lock the owner’s connection before the conditional sync update. Use these
 * writers only after the cursor and updatedAt checks pass in this transaction.
 * PostgreSQL holds the parent lock through both writes.
 */
export async function lockBankConnectionForSync(
  tx: Prisma.TransactionClient,
  userId: string,
  connectionId: string,
) {
  const [locked] = await lockBankConnections(tx, userId, [connectionId]);
  if (!locked) return null;
  return {
    writeProviderAccounts: saveLockedAccounts.bind(null, tx, locked.id),
    writeBankLinks: saveLockedLinks.bind(null, tx, userId, locked.id),
  };
}

export async function writeProviderAccounts(
  tx: Prisma.TransactionClient,
  userId: string,
  connectionId: string,
  accounts: BankAccount[],
  readyIds: string[],
  identities: { from: string; to: string }[] = [],
  paused: ReadonlySet<string> = new Set(),
) {
  await lockBankConnections(tx, userId, [connectionId]);
  await saveLockedAccounts(
    tx,
    connectionId,
    accounts,
    readyIds,
    identities,
    paused,
  );
}

/** Persist the latest reported accounts; omission cannot undo a revocation. */
async function saveLockedAccounts(
  tx: Prisma.TransactionClient,
  connectionId: string,
  accounts: BankAccount[],
  readyIds: string[],
  identities: { from: string; to: string }[],
  paused: ReadonlySet<string>,
) {
  const previous = await tx.bankAccount.findMany({
    where: { connectionId },
    select: {
      providerAccountId: true,
      status: true,
      persistentAccountId: true,
      currentBalance: true,
      availableBalance: true,
      balancesAsOf: true,
      historyComplete: true,
    },
  });
  const reported = new Set(accounts.map((account) => account.accountId));
  if (
    previous.some(
      (row) => row.status === "shared" && !reported.has(row.providerAccountId),
    )
  ) {
    await tx.bankAccount.updateMany({
      where: {
        connectionId,
        status: "shared",
        providerAccountId: { notIn: [...reported] },
      },
      data: { status: "unavailable", historyComplete: false },
    });
  }
  for (const account of accounts) {
    const old = previous.find(
      (row) => row.providerAccountId === account.accountId,
    );
    if (old?.status === "retired") continue;
    const { accountId, persistentAccountId, ...details } = account;
    const from = identities.find((identity) => identity.to === accountId)?.from;
    const predecessor =
      old ?? previous.find((row) => row.providerAccountId === from);
    const data = {
      ...details,
      persistentAccountId:
        persistentAccountId ?? old?.persistentAccountId ?? null,
      status: "shared",
      lastSeenAt: new Date(),
      // Apply this once to the final catalog. A balance can come from
      // /accounts/get even when /transactions/sync omitted the account.
      ...(paused.has(accountId)
        ? {
            currentBalance: predecessor?.currentBalance ?? null,
            availableBalance: predecessor?.availableBalance ?? null,
            balancesAsOf: predecessor?.balancesAsOf ?? null,
            historyComplete: predecessor?.historyComplete ?? false,
          }
        : {
            balancesAsOf: new Date(),
            historyComplete: readyIds.includes(accountId),
          }),
    };
    await tx.bankAccount.upsert({
      where: {
        connectionId_providerAccountId: {
          connectionId,
          providerAccountId: accountId,
        },
      },
      create: { connectionId, providerAccountId: accountId, ...data },
      update: data,
      select: { id: true },
    });
  }
  for (const identity of identities) {
    if (identity.from === identity.to) continue;
    const successor = await tx.bankAccount.findUniqueOrThrow({
      where: {
        connectionId_providerAccountId: {
          connectionId,
          providerAccountId: identity.to,
        },
      },
      select: { id: true },
    });
    await tx.bankAccount.updateMany({
      where: {
        connectionId,
        providerAccountId: identity.from,
        status: { not: "retired" },
      },
      data: {
        status: "retired",
        historyComplete: false,
        supersededById: successor.id,
      },
    });
  }
}

export async function writeBankLinks(
  tx: Prisma.TransactionClient,
  userId: string,
  workspaceId: string,
  connectionId: string,
  mappings: Record<string, BankMapping>,
) {
  await lockBankConnections(tx, userId, [connectionId]);
  await saveLockedLinks(tx, userId, connectionId, workspaceId, mappings);
}

/** Replace live feeds while keeping ended links as evidence for old imports. */
async function saveLockedLinks(
  tx: Prisma.TransactionClient,
  userId: string,
  connectionId: string,
  workspaceId: string,
  mappings: Record<string, BankMapping>,
) {
  const rows = await tx.bankAccount.findMany({
    where: { connectionId },
    select: {
      id: true,
      providerAccountId: true,
      status: true,
      link: { select: { accountId: true, unlinkedAt: true } },
    },
  });
  const ended = rows.filter(
    (row) =>
      row.link &&
      !row.link.unlinkedAt &&
      mappings[row.providerAccountId]?.accountId !== row.link.accountId,
  );
  if (ended.length) {
    await tx.bankAccountLink.updateMany({
      where: {
        bankAccountId: { in: ended.map((row) => row.id) },
        unlinkedAt: null,
      },
      data: { unlinkedAt: new Date() },
    });
  }
  for (const [providerId, mapping] of Object.entries(mappings)) {
    const row = rows.find((row) => row.providerAccountId === providerId);
    if (!row || row.status === "retired")
      throw new Error("Account setup changed. Refresh your bank accounts.");
    const data = {
      workspaceId,
      userId,
      accountId: mapping.accountId,
      startDate: mapping.startDate,
      openingSnapshot: mapping.openingSnapshot
        ? jsonValue(mapping.openingSnapshot)
        : Prisma.DbNull,
      unlinkedAt: null,
    };
    await tx.bankAccountLink.upsert({
      where: { bankAccountId: row.id },
      create: { bankAccountId: row.id, ...data },
      update: data,
      select: { id: true },
    });
  }
  for (const row of ended) {
    const successorId = Object.entries(mappings).find(
      ([, mapping]) => mapping.accountId === row.link!.accountId,
    )?.[0];
    const successor = rows.find(
      (candidate) => candidate.providerAccountId === successorId,
    );
    if (successor && successor.id !== row.id)
      await tx.bankAccount.update({
        where: { id: row.id },
        data: {
          status: "retired",
          historyComplete: false,
          supersededById: successor.id,
        },
        select: { id: true },
      });
  }
}
