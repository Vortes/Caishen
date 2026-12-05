import assert from "node:assert/strict";
import test, { after, afterEach, mock } from "node:test";

const originalSkipValidation = process.env.SKIP_ENV_VALIDATION;
process.env.SKIP_ENV_VALIDATION = "1";
const { db } = await import("../../src/server/db");
const { GET } = await import("../../src/app/api/jobs/daily/route");
const { respondToDailyJob } =
  await import("../../src/server/daily-job-endpoint");
const { Prisma } = await import("../../src/generated/prisma");
if (originalSkipValidation === undefined)
  delete process.env.SKIP_ENV_VALIDATION;
else process.env.SKIP_ENV_VALIDATION = originalSkipValidation;
const originalFindMany = db.workspaceMember.findMany.bind(db.workspaceMember);
const originalConnections = db.bankConnection.findMany.bind(db.bankConnection);
const originalDeliveries = db.dailyDelivery.findMany.bind(db.dailyDelivery);
const originalPurge = db.bankProviderEvent.deleteMany.bind(
  db.bankProviderEvent,
);
const originalSweep = db.partnerInvite.deleteMany.bind(db.partnerInvite);
const originalSecret = process.env.CRON_SECRET;
const secret = "scheduler-fixture-secret-32-characters";

after(() => {
  if (originalSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = originalSecret;
});

afterEach(() => {
  Object.assign(db.workspaceMember, { findMany: originalFindMany });
  Object.assign(db.bankConnection, { findMany: originalConnections });
  Object.assign(db.dailyDelivery, { findMany: originalDeliveries });
  Object.assign(db.bankProviderEvent, { deleteMany: originalPurge });
  Object.assign(db.partnerInvite, { deleteMany: originalSweep });
});

function request(authorization?: string) {
  return new Request("https://caishen.example/api/jobs/daily", {
    headers: authorization ? { authorization } : {},
  });
}

const operations = [
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
  "delete",
  "deleteMany",
  "count",
  "aggregate",
  "groupBy",
];
const clientMethods = [
  "$transaction",
  "$queryRaw",
  "$queryRawUnsafe",
  "$executeRaw",
  "$executeRawUnsafe",
];

/**
 * Replaces every model operation and raw query on the shared client with one
 * that records its name and throws, and returns the record and a restore.
 */
function forbidDatabase() {
  const touched: string[] = [];
  const restores: (() => void)[] = [];
  const sentinel = (name: string) => () => {
    touched.push(name);
    throw new Error("The database must not be queried before authorization.");
  };
  const targets: [string, Record<string, unknown>, string[]][] = [
    ["db", db as unknown as Record<string, unknown>, clientMethods],
    ...Prisma.dmmf.datamodel.models.map(
      ({ name }): [string, Record<string, unknown>, string[]] => [
        name,
        (db as unknown as Record<string, Record<string, unknown>>)[
          name[0]!.toLowerCase() + name.slice(1)
        ]!,
        operations,
      ],
    ),
  ];
  for (const [name, target, methods] of targets)
    for (const method of methods) {
      const original = target[method];
      Object.assign(target, { [method]: sentinel(`${name}.${method}`) });
      restores.push(() => Object.assign(target, { [method]: original }));
    }
  return { touched, restore: () => restores.forEach((restore) => restore()) };
}

void test("hosted jobs reject missing configuration and credentials before reading budgets", async (t) => {
  const database = forbidDatabase();
  t.after(database.restore);
  for (const invalidSecret of [undefined, "too-short"]) {
    if (invalidSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = invalidSecret;
    const response = await GET(request());
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  process.env.CRON_SECRET = secret;
  for (const authorization of [undefined, "Bearer wrong"]) {
    const response = await GET(request(authorization));
    assert.equal(response.status, 401);
  }
  assert.deepEqual(database.touched, []);
});

void test("authorized hosted jobs return their result without caching", async () => {
  process.env.CRON_SECRET = secret;
  const members = mock.fn(async () => []);
  Object.assign(db.workspaceMember, { findMany: members });
  Object.assign(db.bankConnection, { findMany: async () => [] });
  Object.assign(db.dailyDelivery, { findMany: async () => [] });
  Object.assign(db.bankProviderEvent, {
    deleteMany: async () => ({ count: 0 }),
  });
  Object.assign(db.partnerInvite, {
    deleteMany: async () => ({ count: 0 }),
  });
  const response = await GET(request(`Bearer ${secret}`));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = (await response.json()) as Record<string, unknown>;
  assert.equal(result.processed, 0);
  assert.equal(result.failed, 0);
});

void test("one member's failed daily review does not stop the next member's", async () => {
  process.env.CRON_SECRET = secret;
  const createdAt = new Date("2026-10-01T00:00:00Z");
  Object.assign(db.workspaceMember, {
    findMany: async () => [
      { clerkUserId: "user_a", workspaceId: "workspace_a", createdAt },
      { clerkUserId: "user_b", workspaceId: "workspace_b", createdAt },
    ],
  });
  Object.assign(db.bankConnection, { findMany: async () => [] });
  Object.assign(db.dailyDelivery, { findMany: async () => [] });
  Object.assign(db.bankProviderEvent, {
    deleteMany: async () => ({ count: 0 }),
  });
  Object.assign(db.partnerInvite, {
    deleteMany: async () => ({ count: 0 }),
  });
  const readBudget = mock.fn(async (_client: unknown, userId: string) => {
    if (userId === "user_a") throw new Error("budget-fixture-error");
    return null;
  });
  const response = await respondToDailyJob(request(`Bearer ${secret}`), {
    db,
    now: () => new Date("2026-10-17T00:00:00Z"),
    overrides: { readBudget },
    pingUrl: "",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(
    readBudget.mock.calls.map((call) => call.arguments[1]),
    ["user_a", "user_b"],
  );
  assert.ok(readBudget.mock.calls.every((call) => call.arguments[0] === db));
  const result = (await response.json()) as Record<string, unknown>;
  assert.equal(result.processed, 2);
  assert.equal(result.failed, 1);
});

void test("a run the database keeps from starting returns a non-cacheable 503", async () => {
  process.env.CRON_SECRET = secret;
  Object.assign(db.bankConnection, {
    findMany: async () => {
      throw new Error("database-fixture-error");
    },
  });
  Object.assign(db.dailyDelivery, { findMany: async () => [] });
  Object.assign(db.bankProviderEvent, {
    deleteMany: async () => ({ count: 0 }),
  });
  Object.assign(db.partnerInvite, {
    deleteMany: async () => ({ count: 0 }),
  });
  const response = await GET(request(`Bearer ${secret}`));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(await response.text(), /database-fixture-error/);
});
