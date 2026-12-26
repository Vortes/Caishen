import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { TestContext } from "node:test";
import { bankAccountSchema } from "../../src/server/integrations/plaid";
import { PrismaClient, type Prisma } from "../../src/generated/prisma";
import { ObservedRevision } from "../../src/server/api/trpc";
import type { Book, Command } from "../../src/domain/engine";
import { createCaller } from "../../src/server/api/root";
import {
  CLIENT_FORMAT,
  CLIENT_FORMAT_HEADER,
} from "../../src/domain/client-format";
import { bookToRows, type WireRow } from "../../src/domain/rows";
import {
  importStateChange,
  type ImportRowState,
} from "../../src/server/services/bank-import-rows";
import { operationHash } from "../../src/server/services/safety";
import { households } from "../../src/server/storage/households";
import { replaceRows, writeChangeSet } from "../../src/server/storage/rows";

export const databaseClientBuild = `${CLIENT_FORMAT}:test`;

export function storedSample(path: string): Prisma.InputJsonValue {
  return JSON.parse(
    readFileSync(
      new URL(`../stored-data/samples/${path}.json`, import.meta.url),
      "utf8",
    ),
  ) as Prisma.InputJsonValue;
}

/** A household holding a book's rows, with its members. */
export async function createHousehold(
  db: PrismaClient,
  book: Book,
  id?: string,
) {
  const workspace = await db.workspace.create({
    data: { id, revision: 1, resetRevision: 1 },
  });
  await replaceRows(db, workspace.id, bookToRows(book), 1);
  await db.workspaceMember.createMany({
    data: Object.keys(book.budgets).map((clerkUserId) => ({
      clerkUserId,
      workspaceId: workspace.id,
    })),
  });
  return workspace.id;
}

/**
 * Sets a member's bank connection's import state: its import rows, and
 * any connection details on the connection itself.
 */
export async function setConnectionImports(
  db: PrismaClient,
  userId: string,
  connectionId: string,
  state: Partial<ImportRowState> & Record<string, unknown>,
) {
  const { records, resolved, errors, reviews, ...details } = state;
  const accounts = bankAccountSchema.array().optional().parse(details.accounts);
  const household = (await households.load(db, userId))!;
  const change = importStateChange(household.rows, userId, connectionId, {
    records: records ?? [],
    resolved: resolved ?? {},
    errors: errors ?? {},
    reviews: reviews ?? {},
  });
  if (change.after.length) {
    const operationId = randomUUID();
    await writeChangeSet(db, {
      workspaceId: household.workspaceId,
      baseRevision: household.revision,
      changeSet: { ...change, operationId },
      operation: {
        actorId: userId,
        source: "provider",
        type: "test.imports",
        inputHash: operationId,
        command: null,
      },
    });
  }
  await db.bankConnection.update({
    where: { id: connectionId },
    data: { imports: details as Prisma.InputJsonValue },
  });
  // A fixture can advance a connection after its first read migrated it.
  if (
    accounts?.length &&
    (await db.bankAccount.count({ where: { connectionId } }))
  ) {
    for (const account of accounts) {
      const { accountId, persistentAccountId, ...fields } = account;
      const data = {
        ...fields,
        persistentAccountId: persistentAccountId ?? null,
        historyComplete:
          Array.isArray(details.synchronizedAccountIds) &&
          details.synchronizedAccountIds.includes(accountId),
      };
      await db.bankAccount.upsert({
        where: {
          connectionId_providerAccountId: {
            connectionId,
            providerAccountId: accountId,
          },
        },
        create: { connectionId, providerAccountId: accountId, ...data },
        update: data,
      });
    }
  }
}

/** A bank connection with its import state, as bank updates leave it. */
export async function createBankConnection(
  db: PrismaClient,
  {
    data,
  }: { data: Prisma.BankConnectionUncheckedCreateInput & { id: string } },
) {
  await db.bankConnection.create({ data: { ...data, imports: {} } });
  await setConnectionImports(
    db,
    data.clerkUserId,
    data.id,
    data.imports as Partial<ImportRowState> & Record<string, unknown>,
  );
}

type CallerContext = Extract<
  Parameters<typeof createCaller>[0],
  { headers: Headers }
>;

/** An API client speaking the same supported format as the browser. */
export function createDatabaseCaller({
  revision = new ObservedRevision(),
  headers: supplied,
  ...context
}: Omit<CallerContext, "headers" | "revision"> &
  Partial<Pick<CallerContext, "headers" | "revision">>) {
  const headers = new Headers(supplied);
  headers.set(CLIENT_FORMAT_HEADER, String(CLIENT_FORMAT));
  return createCaller({ ...context, headers, revision });
}

export async function pullAll(
  api: ReturnType<typeof createDatabaseCaller>,
  since: number | null = null,
) {
  const rows: WireRow[] = [];
  let first;
  let cursor: string | undefined;
  do {
    const page = await api.sync.pull({
      since,
      cursor,
      clientBuild: databaseClientBuild,
    });
    if (first) assert.equal(page.revision, first.revision);
    first ??= page;
    rows.push(...page.rows);
    cursor = page.nextCursor;
  } while (cursor);
  return { ...first, rows };
}

export function setEnvironment(t: TestContext, values: Record<string, string>) {
  const previous = Object.keys(values).map(
    (key) => [key, process.env[key]] as const,
  );
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, values);
}

export async function deleteWorkspaces(db: PrismaClient, users: string[]) {
  await db.workspace.deleteMany({
    where: {
      OR: [
        { members: { some: { clerkUserId: { in: users } } } },
        { budgetMembers: { some: { userId: { in: users } } } },
      ],
    },
  });
}

/** Fresh API users and budgets; each test owns and removes its data. */
export async function apiFixture(t: TestContext, names = ["Alice"]) {
  const db = new PrismaClient();
  const users = names.map(() => `test-api-${randomUUID()}`);
  const month = "2026-10";
  t.after(async () => {
    await db.reviewEvidence.deleteMany({
      where: { clerkUserId: { in: users } },
    });
    await db.bankConnection.deleteMany({
      where: { clerkUserId: { in: users } },
    });
    await deleteWorkspaces(db, users);
    await db.user.deleteMany({ where: { clerkUserId: { in: users } } });
    await db.$disconnect();
  });
  const people = [];
  for (const [index, userId] of users.entries()) {
    const api = createDatabaseCaller({ db, userId });
    const state = () => api.budget.state({ month });
    const run = async (command: Command) =>
      api.budget.execute({
        command,
        clientId: "test",
        baseRevision: (await state()).revision,
      });
    await api.budget.onboard({
      name: names[index]!,
      month,
      timezone: "America/Los_Angeles",
    });
    people.push({ userId, api, state, run });
  }
  return { db, people };
}

/**
 * A live invitation by email from `senderId`, stored as sending one stores it
 * (without the email), for tests that need two people sharing a budget.
 * Returns the id the recipient signs.
 */
export async function invitationFrom(db: PrismaClient, senderId: string) {
  const { workspaceId } = await db.workspaceMember.findUniqueOrThrow({
    where: { clerkUserId: senderId },
  });
  const id = randomUUID();
  await db.partnerInvite.create({
    data: {
      id,
      tokenHash: randomUUID(),
      workspaceId,
      createdBy: senderId,
      expiresAt: new Date(Date.now() + 86_400_000),
      email: "partner@example.com",
      senderName: "Test Sender",
      washi: "vermilion",
      signature: [],
    },
  });
  return id;
}

export const key = (row: Pick<WireRow, "table" | "id">) =>
  `${row.table} ${row.id}`;
export const sorted = (rows: WireRow[]) =>
  [...rows].sort((a, b) => key(a).localeCompare(key(b)));
export const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export const operation = (actorId: string, command: Command) => ({
  actorId,
  source: "user" as const,
  type: command.type,
  inputHash: operationHash(command),
  command,
});
