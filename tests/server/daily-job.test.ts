import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";

const originalSkipValidation = process.env.SKIP_ENV_VALIDATION;
process.env.SKIP_ENV_VALIDATION = "1";
const { db } = await import("../../src/server/db");
const { GET } = await import("../../src/app/api/jobs/daily/route");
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
const originalPing = process.env.HEALTHCHECKS_PING_URL;
delete process.env.HEALTHCHECKS_PING_URL;
const secret = "scheduler-fixture-secret-32-characters";

after(() => {
  if (originalPing !== undefined)
    process.env.HEALTHCHECKS_PING_URL = originalPing;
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

function forbidDatabase() {
  const touched: string[] = [];
  const restores: (() => void)[] = [];
  const intercept = (name: string, target: object, methods: string[]) => {
    for (const method of methods) {
      const original: unknown = Reflect.get(target, method);
      if (typeof original !== "function") continue;
      Object.assign(target, {
        [method]: () => {
          touched.push(`${name}.${method}`);
          throw new Error(
            "The database must not be queried before authorization.",
          );
        },
      });
      restores.push(() => Object.assign(target, { [method]: original }));
    }
  };
  intercept(
    "db",
    db,
    Object.keys(db).filter((key) => key.startsWith("$")),
  );
  for (const { name } of Prisma.dmmf.datamodel.models) {
    const model: unknown = Reflect.get(
      db,
      name[0]!.toLowerCase() + name.slice(1),
    );
    assert.ok(model && typeof model === "object");
    intercept(name, model, Object.keys(model));
  }
  return { touched, restore: () => restores.forEach((restore) => restore()) };
}

function emptyJob() {
  Object.assign(db.workspaceMember, { findMany: async () => [] });
  Object.assign(db.bankConnection, { findMany: async () => [] });
  Object.assign(db.dailyDelivery, { findMany: async () => [] });
  Object.assign(db.bankProviderEvent, {
    deleteMany: async () => ({ count: 0 }),
  });
  Object.assign(db.partnerInvite, { deleteMany: async () => ({ count: 0 }) });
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
  for (const authorization of [
    undefined,
    "Bearer wrong",
    `Bearer ${"x".repeat(secret.length)}`,
  ]) {
    const response = await GET(request(authorization));
    assert.equal(response.status, 401);
  }
  assert.deepEqual(database.touched, []);
});

void test("authorized hosted jobs return their result without caching", async () => {
  process.env.CRON_SECRET = secret;
  emptyJob();
  const response = await GET(request(`Bearer ${secret}`));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = (await response.json()) as Record<string, unknown>;
  assert.equal(result.processed, 0);
  assert.equal(result.failed, 0);
});

void test("a run the database keeps from starting returns a non-cacheable 503", async () => {
  process.env.CRON_SECRET = secret;
  emptyJob();
  Object.assign(db.bankConnection, {
    findMany: async () => {
      throw new Error("database-fixture-error");
    },
  });
  const response = await GET(request(`Bearer ${secret}`));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(await response.text(), /database-fixture-error/);
});
