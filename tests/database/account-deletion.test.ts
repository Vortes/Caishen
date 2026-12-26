import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { assertDevelopmentDatabase } from "../../src/server/dev/development-database";
import { developmentSeedBankCredential } from "../../src/server/dev/seed-banks";
import { deletePersonalBudget } from "../../src/server/services/account-deletion";
import { encryptBankToken } from "../../src/server/token-crypto";
import { apiFixture } from "./fixtures";

assertDevelopmentDatabase(process.env);

async function deletedMember(t: TestContext) {
  const { db, people } = await apiFixture(t);
  const { userId } = people[0]!;
  const where = { clerkUserId: userId };
  await db.user.update({
    where,
    data: { active: false, deletedAt: new Date() },
  });
  const original = process.env;
  process.env = { ...original, PLAID_CLIENT_ID: "" };
  t.after(() => {
    process.env = original;
  });
  return { db, userId, where };
}

void test("deletion retries a failed production bank removal before erasing the budget", async (t) => {
  const { db, userId, where } = await deletedMember(t);
  Object.assign(process.env, {
    PLAID_ENV: "production",
    PLAID_CLIENT_ID: "test-client",
    PLAID_SECRET: "test-secret",
    PLAID_REDIRECT_URI: "https://example.com/oauth",
    BANK_TOKEN_ENCRYPTION_KEY: "ab".repeat(32),
  });
  await db.bankConnection.create({
    data: {
      clerkUserId: userId,
      id: "test-connection",
      itemId: "test-item",
      encryptedToken: encryptBankToken("test-token", userId),
      imports: {},
    },
  });
  let offline = true;
  const removal = t.mock.method(
    globalThis,
    "fetch",
    async (url: string, init: RequestInit) => {
      assert.equal(url, "https://production.plaid.com/item/remove");
      assert.partialDeepStrictEqual(await new Request(url, init).json(), {
        access_token: "test-token",
      });
      return offline
        ? Response.json(
            { error_code: "INTERNAL_SERVER_ERROR", request_id: "failed" },
            { status: 500 },
          )
        : Response.json({ request_id: "removed" });
    },
  );

  await assert.rejects(deletePersonalBudget(db, userId), {
    code: "INTERNAL_SERVER_ERROR",
  });
  assert.equal(removal.mock.callCount(), 1);
  assert.equal(await db.bankConnection.count({ where }), 1);
  assert.equal(await db.workspaceMember.count({ where }), 1);
  assert.deepEqual(
    await db.bankProviderEvent.findMany({
      where,
      select: { connectionId: true, requestId: true },
    }),
    [{ connectionId: "test-connection", requestId: "failed" }],
  );

  offline = false;
  await deletePersonalBudget(db, userId);
  assert.equal(removal.mock.callCount(), 2);
  assert.equal(await db.bankConnection.count({ where }), 0);
  assert.equal(await db.workspaceMember.count({ where }), 0);
  assert.equal(await db.bankProviderEvent.count({ where }), 0);
});

void test("deletion erases banks disconnected by status or timestamp without Plaid credentials", async (t) => {
  const { db, userId, where } = await deletedMember(t);
  await db.bankConnection.createMany({
    data: [
      {
        clerkUserId: userId,
        itemId: "disconnected-by-status",
        status: "disconnected",
        encryptedToken: "",
        imports: {},
      },
      {
        clerkUserId: userId,
        itemId: "disconnected-by-time",
        encryptedToken: "",
        imports: { disconnectedAt: "2026-10-24T12:00:00.000Z" },
      },
    ],
  });

  await deletePersonalBudget(db, userId);
  assert.equal(await db.bankConnection.count({ where }), 0);
  assert.equal(await db.workspaceMember.count({ where }), 0);
});

void test("deletion treats seed bank credentials as offline only outside production", async (t) => {
  const { db, userId, where } = await deletedMember(t);
  await db.bankConnection.create({
    data: {
      clerkUserId: userId,
      id: "dev-seed-v1-0123456789abcdef01234567:bank:0",
      itemId: "seed-item",
      encryptedToken: developmentSeedBankCredential,
      imports: {},
    },
  });

  process.env.VERCEL_ENV = "production";
  await assert.rejects(deletePersonalBudget(db, userId), {
    code: "NOT_CONFIGURED",
  });
  process.env.VERCEL_ENV = "development";
  await deletePersonalBudget(db, userId);
  assert.equal(await db.bankConnection.count({ where }), 0);
  assert.equal(await db.workspaceMember.count({ where }), 0);
});
