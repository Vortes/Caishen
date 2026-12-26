import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "../../src/generated/prisma";
import { findOperation } from "../../src/server/storage/rows";
import { emailPreferenceToken } from "../../src/server/services/email-preferences";
import { deletePersonalBudget } from "../../src/server/services/account-deletion";
import { assertDevelopmentDatabase } from "../../src/server/dev/development-database";
import type { Command } from "../../src/domain/engine";
import {
  createDatabaseCaller as createCaller,
  setEnvironment,
  invitationFrom,
} from "./fixtures";

assertDevelopmentDatabase(process.env);
const db = new PrismaClient();
const users: string[] = [];
const workspaces = new Set<string>();
const caller = (userId: string) => createCaller({ db, userId });
const month = "2026-10";

async function member(name: string) {
  const id = `test-batch1-${randomUUID()}`;
  users.push(id);
  const api = caller(id);
  await api.budget.onboard({ name, month, timezone: "America/Los_Angeles" });
  const membership = await db.workspaceMember.findUniqueOrThrow({
    where: { clerkUserId: id },
  });
  workspaces.add(membership.workspaceId);
  return { id, api, workspaceId: membership.workspaceId };
}

test.after(async () => {
  await db.workspace.deleteMany({ where: { id: { in: [...workspaces] } } });
  await db.bankProviderEvent.deleteMany({
    where: { clerkUserId: { in: users } },
  });
  await db.user.deleteMany({ where: { clerkUserId: { in: users } } });
  await db.$disconnect();
});

void test("onboarding saves the chosen daily email preference", async () => {
  const id = `test-batch1-${randomUUID()}`;
  users.push(id);
  const api = caller(id);
  await api.budget.onboard({
    name: "My budget",
    month,
    timezone: "America/New_York",
    emailEnabled: false,
  });
  const membership = await db.workspaceMember.findUniqueOrThrow({
    where: { clerkUserId: id },
  });
  workspaces.add(membership.workspaceId);
  const state = await api.budget.state({ month });
  assert.equal(state.view?.budget.settings.emailEnabled, false);
  assert.equal(state.view?.budget.settings.timezone, "America/New_York");
});

void test("revisiting setup replaces only the categories selected during onboarding", async () => {
  const owner = await member("My budget");
  const save = async (names: string[]) => {
    const state = await owner.api.budget.state({ month });
    await owner.api.budget.setupCategories({
      operationId: randomUUID(),
      expectedRevision: state.revision,
      categories: names.map((name) => ({
        categoryId: `setup:Everyday:${name}`,
        name,
        group: "Everyday",
      })),
    });
  };
  await save(["Groceries", "Dining out"]);
  await owner.api.budget.execute({
    clientId: "batch1-test",
    baseRevision: (await owner.api.budget.state({ month })).revision,
    command: {
      type: "category.add",
      id: randomUUID(),
      categoryId: "manual",
      name: "Travel",
    },
  });
  await save(["Groceries", "Climbing gym"]);
  const state = await owner.api.budget.state({ month });
  assert.equal(
    state.view?.budget.categories.find((category) => category.id === "manual")
      ?.name,
    "Travel",
  );
  assert.deepEqual(
    state.view?.budget.categories
      .filter((category) => category.id.startsWith("setup:"))
      .map((category) => category.name),
    ["Groceries", "Climbing gym"],
  );
});

void test("opening an email link leaves delivery on until its signed token is submitted", async (t) => {
  setEnvironment(t, { CLERK_SECRET_KEY: "batch1-test-signing-key" });
  const owner = await member("My budget");
  const token = emailPreferenceToken(owner.id);
  const visitor = createCaller({ db, userId: null });
  assert.equal(
    (await visitor.budget.emailSubscription({ token })).enabled,
    true,
  );
  assert.equal(
    (await owner.api.budget.state({ month })).view?.budget.settings
      .emailEnabled,
    true,
  );
  await visitor.budget.setEmailSubscription({ token, enabled: false });
  assert.equal(
    (await owner.api.budget.state({ month })).view?.budget.settings
      .emailEnabled,
    false,
  );
  await visitor.budget.setEmailSubscription({ token, enabled: true });
  assert.equal(
    (await owner.api.budget.state({ month })).view?.budget.settings
      .emailEnabled,
    true,
  );
  await assert.rejects(
    () =>
      visitor.budget.setEmailSubscription({
        token: `${token}x`,
        enabled: false,
      }),
    { code: "NOT_FOUND" },
  );
});

void test("deleting a personal budget erases private data and freezes the partner’s existing balance", async () => {
  const owner = await member("Private budget");
  const partner = await member("Partner budget");
  await partner.api.budget.joinInvitation({
    id: await invitationFrom(db, owner.id),
  });
  const run = async (api: typeof owner.api, command: Command) => {
    const state = await api.budget.state({ month });
    return api.budget.execute({
      command,
      baseRevision: state.revision,
      clientId: "batch1-test",
    });
  };
  const accountOperationId = randomUUID();
  for (const person of [owner, partner]) {
    await run(person.api, {
      type: "account.add",
      id: person === owner ? accountOperationId : randomUUID(),
      accountId: "checking",
      name: "Private bank",
      kind: "cash",
      openingBalance: 100_000,
      date: "2026-10-01",
    });
    await run(person.api, {
      type: "category.add",
      id: randomUUID(),
      categoryId: "food",
      name: "Food",
    });
  }
  const savedAccount = () =>
    findOperation(db, owner.workspaceId, accountOperationId);
  const original = await savedAccount();
  assert.ok(original?.command && original.changeSet);
  const partnerId = (
    await owner.api.budget.state({ month })
  ).view!.accounts.find(
    (account) => account.linkedUserId === partner.id && !account.closed,
  )!.id;
  await run(owner.api, {
    type: "transaction.upsert",
    id: randomUUID(),
    transactionId: "shared-shop",
    accountId: "checking",
    amount: -10_000,
    date: "2026-10-02",
    payee: "Market",
    categoryId: "food",
    counterpartyShare: { accountId: partnerId, amount: 5_000 },
  });
  const before = await partner.api.budget.state({ month });
  assert.equal(
    before.view?.accounts.find(
      (account) =>
        account.kind === "person" && !!account.linkedUserId && !account.closed,
    )?.balance,
    -5_000,
  );
  await db.user.update({
    where: { clerkUserId: owner.id },
    data: { active: false, deletedAt: new Date() },
  });
  await deletePersonalBudget(db, owner.id);
  const erased = await savedAccount();
  assert.equal(erased?.command, null);
  assert.equal(erased.changeSet, null);
  const after = await partner.api.budget.state({ month });
  const closed = (view: typeof after.view) =>
    view?.accounts.find(
      (account) => account.kind === "person" && !!account.closed,
    );
  assert.equal(closed(after.view)?.name, "Deleted partner");
  assert.equal(closed(after.view)?.balance, -5_000);
  assert.equal(
    after.view?.accounts.find(
      (account) =>
        account.kind === "person" && !!account.linkedUserId && !account.closed,
    ),
    undefined,
    "the partner slot is free again",
  );
  assert.equal(after.view?.cash, before.view?.cash);
  assert.equal(after.view?.readyToAssign, before.view?.readyToAssign);
  assert.equal(after.view?.personalSpending, before.view?.personalSpending);
  assert.ok(!JSON.stringify(after).includes("Private budget"));
  await assert.rejects(() => owner.api.budget.state({ month }), {
    code: "FORBIDDEN",
  });
  await run(partner.api, {
    type: "transaction.upsert",
    id: randomUUID(),
    transactionId: "new-shop",
    accountId: "checking",
    amount: -2_000,
    date: "2026-10-03",
    payee: "Market",
    categoryId: "food",
  });
  assert.equal(
    closed((await partner.api.budget.state({ month })).view)?.balance,
    -5_000,
  );
  await deletePersonalBudget(db, owner.id);
  assert.equal(
    closed((await partner.api.budget.state({ month })).view)?.balance,
    -5_000,
  );
  await assert.rejects(
    () =>
      run(partner.api, {
        type: "transaction.upsert",
        id: randomUUID(),
        transactionId: "new-shared-shop",
        accountId: "checking",
        amount: -10_000,
        date: "2026-10-03",
        payee: "Market",
        categoryId: "food",
        counterpartyShare: { accountId: closed(after.view)!.id, amount: 5_000 },
      }),
    { message: /frozen/ },
  );
});

void test("full account deletion erases the owner's provider events and preserves another user's audit trail", async () => {
  const owner = await member("Private budget");
  const other = await member("Another budget");
  for (const person of [owner, other])
    await db.bankProviderEvent.create({
      data: {
        clerkUserId: person.id,
        connectionId: `former-connection-${person.id}`,
        kind: "request",
        method: "/accounts/get",
        requestId: `request-${person.id}`,
      },
    });
  await db.user.update({
    where: { clerkUserId: owner.id },
    data: { active: false, deletedAt: new Date() },
  });

  await deletePersonalBudget(db, owner.id);

  const remaining = await db.bankProviderEvent.findMany({
    where: { clerkUserId: { in: [owner.id, other.id] } },
    select: { clerkUserId: true },
  });
  assert.deepEqual(remaining, [{ clerkUserId: other.id }]);
});
