import assert from "node:assert/strict";
import test from "node:test";
import { neon, child as worktreeChild } from "./neon-fixture";
import { bookSchema, projectBook } from "../../src/domain/engine";
import {
  assertDevelopmentSeedEnvironment,
  developmentSeedIdentity,
} from "../../src/server/dev/seed-database";
import {
  buildDevelopmentSeed,
  developmentToday,
} from "../../src/server/dev/seed-scenarios";

const options = { userId: "alex", partnerId: "jordan", asOf: "2026-10-17" };
function seedFixture() {
  const seed = buildDevelopmentSeed(options);
  return {
    seed,
    primary: projectBook(seed.book, "alex", seed.month),
    partner: projectBook(seed.book, "jordan", seed.month),
  };
}

void test("development seeds repeat exactly and load as a valid budget", () => {
  const { seed } = seedFixture();
  assert.deepEqual(seed, buildDevelopmentSeed(options));
  assert.deepEqual(bookSchema.parse(seed.book), seed.book);
  assert.equal(seed.firstMonth, "2026-08");
});

void test("the development budget provides cash and credit accounts with email disabled", () => {
  const { primary, partner } = seedFixture();
  assert.ok(primary.accounts.some((account) => account.kind === "cash"));
  assert.ok(primary.accounts.some((account) => account.kind === "credit"));
  assert.equal(primary.budget.settings.emailEnabled, false);
  assert.equal(partner.budget.settings.emailEnabled, false);
});

void test("the development budget has expected income for this month and the next", () => {
  const { seed } = seedFixture();
  for (const userId of ["alex", "jordan"])
    for (const month of [seed.month, "2026-11"])
      assert.ok(
        (projectBook(seed.book, userId, month).expectedIncome ?? 0) > 0,
      );
});

void test("the former-partner seed keeps the closed ledger and frees the partner slot", () => {
  const original = seedFixture().primary;
  const seed = buildDevelopmentSeed({ ...options, scenario: "former-partner" });
  const view = projectBook(seed.book, "alex", seed.month);
  assert.equal(view.members.length, 1);
  assert.equal(
    view.accounts.some((account) => account.linkedUserId),
    false,
  );
  const former = view.accounts.find(
    (account) => account.kind === "person" && account.closed,
  )!;
  assert.equal(former.name, "Jordan");
  assert.equal(former.closed?.by, "alex");
  assert.equal(
    former.balance,
    original.accounts.find((account) => account.linkedUserId)!.balance,
  );
  assert.ok(view.formerPartnerLedgers[former.id]!.length > 0);
  assert.equal(view.cash, original.cash);
  assert.equal(view.readyToAssign, original.readyToAssign);
});

void test("the development budget includes cash and credit overspending", () => {
  const { primary } = seedFixture();
  assert.ok(
    primary.categories.some(
      (category) => category.available < 0 && category.cashOverspending > 0,
    ),
  );
  assert.ok(
    primary.categories.some(
      (category) => category.available < 0 && category.cashOverspending === 0,
    ),
  );
});

void test("the development budget includes a snoozed target", () => {
  const { seed, primary } = seedFixture();
  assert.ok(
    primary.categories.some((category) =>
      category.target?.snoozedMonths.includes(seed.month),
    ),
  );
});

void test("the development budget includes fixed and variable-rate loans", () => {
  const { primary } = seedFixture();
  const student = primary.budget.loans.find((loan) => loan.id === "student")!;
  assert.equal(student.variable, true);
  assert.ok(student.rates.length > 1);
  const personal = primary.budget.loans.find((loan) => loan.id === "personal")!;
  assert.equal(personal.variable, false);
  assert.equal(personal.rates.length, 1);
});

void test("the development budget retains correction, merge and removal history", () => {
  const { primary } = seedFixture();
  assert.ok(
    primary.audit.some(
      (entry) => entry.type === "cover" && entry.source === "user",
    ),
  );
  const lastChanges = primary.budget.transactions.map(
    (transaction) => transaction.history.at(-1)?.reason,
  );
  assert.ok(lastChanges.includes("updated"));
  assert.ok(lastChanges.includes("merged"));
  assert.ok(
    primary.budget.transactions.some(
      (transaction) =>
        transaction.removed && transaction.history.at(-1)?.reason === "removed",
    ),
  );
});

void test("the development budget has no purchases waiting for category approval", () => {
  const { primary, partner } = seedFixture();
  for (const view of [primary, partner])
    assert.equal(
      view.budget.transactions.filter(
        (transaction) => !transaction.removed && !transaction.reviewed,
      ).length,
      0,
    );
});

void test("the development budget includes pending income and agent categorization", () => {
  const { primary } = seedFixture();
  const payroll = primary.budget.transactions.find(
    (item) => item.id === "pending-payroll",
  )!;
  assert.equal(payroll.status, "pending");
  assert.equal(payroll.kind, "income");
  assert.equal(payroll.amount, 325_000);
  const purchase = primary.budget.transactions.find(
    (item) => item.id === "review-groceries",
  )!;
  assert.equal(purchase.kind, "purchase");
  assert.equal(purchase.categoryId, "groceries");
  const creation = primary.audit.find(
    (entry) => entry.id === purchase.history[0]!.operationId,
  )!;
  assert.equal(creation.type, "transaction.upsert");
  assert.equal(creation.source, "agent");
});

void test("the development budget keeps unrelated partner purchases private", () => {
  const { primary, partner } = seedFixture();
  // Alex's work hotel, shared with Cedar Labs and not with Jordan.
  const hotel = primary.budget.transactions.find(
    (transaction) => transaction.id === "conference-hotel",
  );
  assert.ok(hotel, "Alex's budget holds the work conference hotel");
  assert.ok(!JSON.stringify(partner).includes(hotel.payee));
});

void test("the development budget carries savings forward without carrying cash overspending", () => {
  const { seed, primary } = seedFixture();
  const savings = primary.categories.find(
    (category) => category.id === "emergency",
  )!.available;
  assert.ok(savings > 0);
  const health = primary.categories.find(
    (category) => category.id === "health",
  )!;
  assert.ok(health.available < 0 && health.cashOverspending > 0);
  const nextMonth = projectBook(seed.book, "alex", "2026-11");
  assert.equal(
    nextMonth.categories.find((category) => category.id === "emergency")!
      .available,
    savings,
  );
  assert.equal(
    nextMonth.categories.find((category) => category.id === "health")!
      .available,
    0,
  );
});

void test("seed dates work at month/year boundaries and never create future activity", () => {
  for (const asOf of ["2026-01-01", "2026-02-28", "2028-02-29", "2026-10-17"]) {
    const seed = buildDevelopmentSeed({
      userId: "alex",
      partnerId: "jordan",
      asOf,
    });
    for (const budget of Object.values(seed.book.budgets))
      assert.ok(
        budget.transactions.every((transaction) => transaction.date <= asOf),
      );
    assert.doesNotThrow(() => projectBook(seed.book, "alex", seed.month));
  }
  assert.equal(
    developmentToday(new Date("2026-10-18T01:00:00Z")),
    "2026-10-17",
  );
  assert.throws(
    () => buildDevelopmentSeed({ userId: "same", partnerId: "same" }),
    /different participants/,
  );
  assert.throws(
    () =>
      buildDevelopmentSeed({
        userId: "alex",
        partnerId: "jordan",
        asOf: "2026-02-30",
      }),
    /valid/,
  );
});

void test("seeding rejects production, lookalike endpoints, and live auth keys", () => {
  const development = {
    ...neon,
    DATABASE_URL:
      "postgresql://user:pass@ep-still-pond-a1b2c3d4-pooler.us-east-1.aws.neon.tech/db",
  };
  assert.doesNotThrow(() => assertDevelopmentSeedEnvironment(development));
  assert.doesNotThrow(() =>
    assertDevelopmentSeedEnvironment({
      DATABASE_URL: "postgresql://user:pass@localhost/db",
    }),
  );
  const worktree = {
    ...neon,
    DATABASE_URL:
      "postgresql://user:pass@ep-quiet-lake-a1b2c3d4-pooler.us-east-1.aws.neon.tech/db",
    NEON_BRANCH: "dev-worktree-db",
  };
  const child = {
    ...worktreeChild,
    hosts: ["ep-quiet-lake-a1b2c3d4-pooler.us-east-1.aws.neon.tech"],
  };
  assert.doesNotThrow(() =>
    assertDevelopmentSeedEnvironment(worktree, () => child),
  );
  assert.throws(() =>
    assertDevelopmentSeedEnvironment(worktree, () => ({
      ...child,
      parentId: null,
    })),
  );
  for (const env of [
    { ...development, NODE_ENV: "production" },
    { ...development, VERCEL_ENV: "production" },
    { ...development, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_live_example" },
    { ...development, CLERK_SECRET_KEY: "sk_live_example" },
    {
      ...neon,
      DATABASE_URL:
        "postgresql://user:pass@ep-production.us-east-1.aws.neon.tech/db",
    },
    {
      ...neon,
      DATABASE_URL:
        "postgresql://user:pass@ep-still-pond-a1b2c3d4.evil.example/db",
    },
    {
      ...neon,
      DATABASE_URL:
        "postgresql://user:pass@ep-still-pond-a1b2c3d4-extra.us-east-1.aws.neon.tech/db",
    },
  ])
    assert.throws(() => assertDevelopmentSeedEnvironment(env));
  assert.equal(
    developmentSeedIdentity("alex", "jordan").workspaceId,
    developmentSeedIdentity("jordan", "alex").workspaceId,
  );
  const alex = developmentSeedIdentity("alex");
  assert.equal(alex.partnerId, "dev-seed-partner-4135aa9dc1b842a653dea846");
  assert.notEqual(alex.partnerId, developmentSeedIdentity("jordan").partnerId);
  assert.deepEqual(developmentSeedIdentity("alex"), alex);
});
