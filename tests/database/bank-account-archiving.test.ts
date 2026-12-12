import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";

import { createBook, type LedgerCommand } from "../../src/domain/engine";
import { PrismaClient } from "../../src/generated/prisma";
import { ObservedRevision } from "../../src/server/api/trpc";
import { assertDevelopmentDatabase } from "../../src/server/dev/development-database";
import { bankSetupDate } from "../../src/server/services/bank-account-setup";
import { encryptBankToken } from "../../src/server/token-crypto";
import {
  createBankConnection,
  createDatabaseCaller as createCaller,
  createHousehold,
} from "./fixtures";
import {
  accountsGetResponse,
  itemGetResponse,
  mockPlaid,
  plaidAccount,
  plaidTransaction,
  transactionsSyncResponse,
} from "./plaid-fake";

// Archiving or excluding a bank-fed account through the public budget API,
// with Plaid answered at its HTTP boundary: the account stops taking new
// bank activity while its siblings on the same login keep updating, and an
// explicit restore resumes the feed on the same account.
assertDevelopmentDatabase(process.env);

type Transaction = ReturnType<typeof plaidTransaction>;
type Account = ReturnType<typeof plaidAccount>;

/**
 * One Plaid Item that keeps a log of what happened at the bank. A sync from a
 * cursor answers everything logged since it; a sync without one answers the
 * whole history, as Plaid does.
 */
function fakeBank(t: TestContext, accounts: Account[]) {
  const bank = {
    accounts,
    log: [] as {
      added: Transaction[];
      modified: Transaction[];
      removed: { transaction_id: string; account_id: string }[];
    }[],
    /** Runs while Plaid answers /accounts/get, like a request racing a sync. */
    duringAccounts: undefined as (() => Promise<void>) | undefined,
    happen(change: {
      added?: Transaction[];
      modified?: Transaction[];
      removed?: { transaction_id: string; account_id: string }[];
    }) {
      bank.log.push({
        added: change.added ?? [],
        modified: change.modified ?? [],
        removed: change.removed ?? [],
      });
    },
    balance(accountId: string, current: number) {
      bank.accounts = bank.accounts.map((account) =>
        account.account_id === accountId
          ? { ...account, balances: { ...account.balances, current } }
          : account,
      );
    },
  };
  mockPlaid(t.mock, {
    "/item/get": () => itemGetResponse(),
    "/accounts/get": async () => {
      const during = bank.duringAccounts;
      bank.duringAccounts = undefined;
      await during?.();
      return accountsGetResponse(bank.accounts, {
        institution_id: "ins_archive",
        institution_name: "Archive Bank",
      });
    },
    "/transactions/sync": ({ body }) => {
      const from =
        typeof body.cursor === "string" ? Number(body.cursor.slice(1)) : 0;
      const since = bank.log.slice(from);
      return transactionsSyncResponse({
        added: since.flatMap((entry) => entry.added),
        modified: since.flatMap((entry) => entry.modified),
        removed: since.flatMap((entry) => entry.removed),
        accounts: bank.accounts,
        next_cursor: `c${bank.log.length}`,
      });
    },
  });
  return bank;
}

const checking = (current = 500) =>
  plaidAccount({
    account_id: "checking",
    name: "Everyday checking",
    mask: "1111",
    persistent_account_id: "persistent-checking",
    balances: { current },
  });
const savings = (current = 1000, accountId = "savings") =>
  plaidAccount({
    account_id: accountId,
    name: "Rainy day savings",
    mask: "2222",
    subtype: "savings",
    persistent_account_id: "persistent-savings",
    balances: { current },
  });

const card = () =>
  plaidAccount({
    account_id: "card",
    name: "Travel card",
    mask: "3333",
    type: "credit",
    subtype: "credit card",
    persistent_account_id: "persistent-card",
    balances: { current: 0 },
  });

/**
 * A member whose checking and savings are set up from one bank login, with
 * the first update done. Archiving tests start savings empty, since only an
 * account holding nothing is archived without moving its money.
 */
async function linkedBank(
  t: TestContext,
  { savingsBalance = 1000, withCard = false } = {},
) {
  const db = new PrismaClient();
  const userId = `bank-archiving-${randomUUID()}`;
  const connectionId = randomUUID();
  const today = bankSetupDate("America/Los_Angeles");
  const month = today.slice(0, 7);
  // The budget starts the month before, so accounts can open before today.
  const started = new Date(`${month}-01T12:00:00Z`);
  started.setUTCMonth(started.getUTCMonth() - 1);
  const startMonth = started.toISOString().slice(0, 7);
  const saved = { ...process.env };
  Object.assign(process.env, {
    PLAID_CLIENT_ID: "fixture-client",
    PLAID_SECRET: "fixture-secret",
    PLAID_ENV: "production",
    PLAID_REDIRECT_URI: "https://caishen.example/banks/oauth",
    BANK_TOKEN_ENCRYPTION_KEY: "a".repeat(64),
  });
  await db.user.create({ data: { clerkUserId: userId } });
  const workspaceId = await createHousehold(
    db,
    createBook(userId, "Archiving", startMonth),
  );
  t.after(async () => {
    process.env = saved;
    await db.bankConnection.deleteMany({ where: { clerkUserId: userId } });
    await db.workspace.delete({ where: { id: workspaceId } });
    await db.user.delete({ where: { clerkUserId: userId } });
    await db.$disconnect();
  });
  await createBankConnection(db, {
    data: {
      id: connectionId,
      clerkUserId: userId,
      itemId: `item-${connectionId}`,
      encryptedToken: encryptBankToken("fixture-access-token", userId),
      imports: {},
      accountMappings: {},
    },
  });
  const api = createCaller({
    db,
    userId,
    revision: new ObservedRevision(),
    headers: new Headers(),
  });
  const bank = fakeBank(t, [
    checking(),
    savings(savingsBalance),
    ...(withCard ? [card()] : []),
  ]);
  await api.budget.sync();
  const state = () => api.budget.state({ month });
  const { accountIds } = await api.budget.setupBankAccounts({
    connectionId,
    operationId: randomUUID(),
    expectedRevision: (await state()).revision,
    accounts: [
      { providerAccountId: "checking", name: "Checking", expectedBalance: 500 },
      {
        providerAccountId: "savings",
        name: "Savings",
        expectedBalance: savingsBalance,
      },
      ...(withCard
        ? [{ providerAccountId: "card", name: "Card", expectedBalance: 0 }]
        : []),
    ],
  });
  const [checkingId, savingsId, cardId] = accountIds as [
    string,
    string,
    string | undefined,
  ];
  const run = async (command: LedgerCommand) =>
    api.budget.execute({
      command,
      clientId: "test",
      baseRevision: (await state()).revision,
    });
  const setStatus = (
    accountId: string,
    status: "active" | "archived" | "excluded",
    id: string = randomUUID(),
  ) => run({ type: "account.status", id, accountId, status, date: today });
  /** The bank activity waiting in the inbox, by payee and budget account. */
  const inbox = async () =>
    (await state()).imports.map((item) => [item.payee, item.accountId]);
  let next = 0;
  const purchase = (
    accountId: string,
    name: string,
    fields: Partial<Parameters<typeof plaidTransaction>[0]> = {},
  ) =>
    plaidTransaction({
      transaction_id: `tx-${++next}`,
      account_id: accountId,
      amount: 12.5,
      date: today,
      name,
      ...fields,
    });
  return {
    db,
    api,
    bank,
    today,
    startMonth,
    state,
    connectionId,
    checkingId,
    savingsId,
    cardId: cardId!,
    run,
    setStatus,
    inbox,
    purchase,
  };
}

void test("an excluded account takes no new bank activity while its sibling on the same login keeps updating", async (t) => {
  const h = await linkedBank(t);
  await h.setStatus(h.savingsId, "excluded");
  h.bank.happen({
    added: [
      h.purchase("checking", "Corner grocer"),
      h.purchase("savings", "Savings transfer fee"),
    ],
  });
  await h.api.budget.sync();
  assert.deepEqual(await h.inbox(), [["Corner grocer", h.checkingId]]);
});

void test("restoring resumes updates on the original account without bringing back what arrived while it was paused", async (t) => {
  const h = await linkedBank(t, { savingsBalance: 0 });
  await h.setStatus(h.savingsId, "archived");
  h.bank.happen({ added: [h.purchase("savings", "While archived")] });
  await h.api.budget.sync();
  await h.setStatus(h.savingsId, "active");
  h.bank.happen({ added: [h.purchase("savings", "After restore")] });
  await h.api.budget.sync();
  assert.deepEqual(await h.inbox(), [["After restore", h.savingsId]]);
});

void test("a paused account keeps the bank balance it had when it was paused until it is restored", async (t) => {
  const h = await linkedBank(t);
  const balances = async () =>
    Object.fromEntries(
      (await h.state()).connections[0]!.accounts.map((account) => [
        account.accountId,
        account.currentBalance,
      ]),
    );
  await h.setStatus(h.savingsId, "excluded");
  h.bank.balance("checking", 480);
  h.bank.balance("savings", 900);
  await h.api.budget.sync();
  assert.deepEqual(await balances(), { checking: 480, savings: 1000 });
  await h.setStatus(h.savingsId, "active");
  await h.api.budget.sync();
  assert.deepEqual(await balances(), { checking: 480, savings: 900 });
});

void test("an account with bank activity waiting for review is archived only once that activity is reviewed or rejected", async (t) => {
  const h = await linkedBank(t, { savingsBalance: 0 });
  h.bank.happen({
    added: [
      h.purchase("savings", "Pending deposit hold", { pending: true }),
      h.purchase("savings", "Posted interest", { amount: -0.5 }),
    ],
  });
  await h.api.budget.sync();
  await assert.rejects(h.setStatus(h.savingsId, "archived"), {
    message:
      "Review or reject the bank activity waiting for Savings before archiving it.",
  });
  for (const item of (await h.state()).imports)
    await h.api.budget.resolveImport({
      connectionId: item.connectionId,
      logicalId: item.logicalId,
      expectedFingerprint: item.fingerprint,
      operationId: randomUUID(),
      expectedRevision: (await h.state()).revision,
      ignore: true,
    });
  await h.setStatus(h.savingsId, "archived");
  assert.equal(
    (await h.state()).view!.accounts.find(
      (account) => account.id === h.savingsId,
    )?.inactive,
    "archived",
  );
});

void test("undoing a restore does not archive an account while its bank activity waits for review", async (t) => {
  const h = await linkedBank(t, { savingsBalance: 0 });
  await h.setStatus(h.savingsId, "archived");
  const restore = randomUUID();
  await h.setStatus(h.savingsId, "active", restore);
  h.bank.happen({
    added: [h.purchase("savings", "Pending deposit hold", { pending: true })],
  });
  await h.api.budget.sync();
  await assert.rejects(
    h.run({ type: "revert", id: randomUUID(), targetOperationId: restore }),
    {
      message:
        "Review or reject the bank activity waiting for Savings before archiving it.",
    },
  );
  assert.deepEqual(await h.inbox(), [["Pending deposit hold", h.savingsId]]);
});

void test("bank activity saved before an account was excluded cannot be recorded or rejected until it is restored", async (t) => {
  const h = await linkedBank(t);
  h.bank.happen({ added: [h.purchase("savings", "Posted before")] });
  await h.api.budget.sync();
  const [item] = (await h.state()).imports;
  await h.setStatus(h.savingsId, "excluded");
  const decide = async (decision: "record" | "reject") =>
    h.api.budget.resolveImport({
      connectionId: item!.connectionId,
      logicalId: item!.logicalId,
      expectedFingerprint: item!.fingerprint,
      expectedRevision: (await h.state()).revision,
      ...(decision === "reject"
        ? { operationId: randomUUID(), ignore: true }
        : {
            command: {
              type: "transaction.upsert",
              id: randomUUID(),
              transactionId: randomUUID(),
              accountId: h.savingsId,
              date: item!.date,
              amount: item!.amount,
              payee: item!.payee,
            },
          }),
    });
  const refused = {
    message: "Restore Savings before changing its bank activity.",
  };
  await assert.rejects(decide("record"), refused);
  await assert.rejects(decide("reject"), refused);
  await h.setStatus(h.savingsId, "active");
  assert.deepEqual(await h.inbox(), [["Posted before", h.savingsId]]);
  await decide("reject");
  assert.deepEqual(await h.inbox(), []);
});

void test("a card payment is not matched with a card's saved bank activity while the card is excluded", async (t) => {
  const h = await linkedBank(t, { withCard: true });
  h.bank.happen({
    added: [h.purchase("card", "Payment thank you", { amount: -100 })],
  });
  await h.api.budget.sync();
  await h.setStatus(h.cardId, "excluded");
  h.bank.happen({
    added: [
      h.purchase("checking", "CHASE CREDIT CRD AUTOPAY", { amount: 100 }),
    ],
  });
  await h.api.budget.sync();
  assert.deepEqual(await h.inbox(), [
    ["CHASE CREDIT CRD AUTOPAY", h.checkingId],
  ]);
  assert.deepEqual(
    (await h.state())
      .view!.budget.transactions.filter(
        (transaction) => transaction.accountId === h.cardId,
      )
      .map((transaction) => transaction.payee),
    ["Starting Balance"],
  );
});

void test("a linked payment blocks exclusion and later payments are not booked onto the archived card", async (t) => {
  const h = await linkedBank(t, { withCard: true });
  h.bank.happen({
    added: [
      h.purchase("checking", "CHASE CREDIT CRD AUTOPAY", { amount: 100 }),
      h.purchase("card", "Payment thank you", { amount: -100 }),
    ],
  });
  await h.api.budget.sync();
  const transactions = async () => (await h.state()).view!.budget.transactions;
  const paid = (await transactions()).find(
    (transaction) =>
      transaction.accountId === h.checkingId &&
      transaction.kind === "card-payment",
  );
  await h.run({
    type: "transaction.approve",
    id: randomUUID(),
    transactionIds: [paid!.id],
  });
  await assert.rejects(
    h.setStatus(h.cardId, "excluded"),
    /Resolve 1 transaction in Card/,
  );
  await h.run({
    type: "account.status",
    id: randomUUID(),
    accountId: h.cardId,
    status: "archived",
    date: h.today,
    adjustmentId: randomUUID(),
    adjustment: -10_000,
  });
  const cardBefore = (await transactions()).filter(
    (transaction) => transaction.accountId === h.cardId,
  );
  h.bank.happen({
    added: [
      h.purchase("checking", "CHASE CREDIT CRD AUTOPAY", { amount: 100 }),
    ],
  });
  await h.api.budget.sync();
  assert.deepEqual(await h.inbox(), [
    ["CHASE CREDIT CRD AUTOPAY", h.checkingId],
  ]);
  assert.deepEqual(
    (await transactions()).filter(
      (transaction) => transaction.accountId === h.cardId,
    ),
    cardBefore,
  );
});

void test("a bank update books nothing onto an excluded account's existing purchases", async (t) => {
  const h = await linkedBank(t);
  const purchaseId = randomUUID();
  await h.run({
    type: "transaction.upsert",
    id: randomUUID(),
    transactionId: purchaseId,
    accountId: h.savingsId,
    date: h.today,
    amount: -2000,
    payee: "Dana",
    status: "posted",
  });
  await h.setStatus(h.savingsId, "excluded");
  await h.run({
    type: "person.add",
    id: randomUUID(),
    accountId: randomUUID(),
    name: "Dana",
  });
  await h.api.budget.sync();
  const purchase = (await h.state()).view!.budget.transactions.find(
    (transaction) => transaction.id === purchaseId,
  );
  assert.equal(purchase?.counterpartyShare, undefined);
});

void test("an archived account stays paused when the bank stops and resumes sharing it under a new id, and restoring resumes its feed on the same account", async (t) => {
  const h = await linkedBank(t, { savingsBalance: 0 });
  await h.setStatus(h.savingsId, "archived");
  h.bank.accounts = [checking()];
  await h.api.budget.sync();
  h.bank.accounts = [checking(), savings(0, "savings-reissued")];
  h.bank.happen({
    added: [h.purchase("savings-reissued", "While archived")],
  });
  await h.api.budget.sync();
  assert.deepEqual(await h.inbox(), []);
  assert.equal(
    (await h.state()).view!.accounts.find(
      (account) => account.id === h.savingsId,
    )?.inactive,
    "archived",
  );
  await h.setStatus(h.savingsId, "active");
  h.bank.happen({
    added: [h.purchase("savings-reissued", "After restore")],
  });
  await h.api.budget.sync();
  assert.deepEqual(await h.inbox(), [["After restore", h.savingsId]]);
});

void test("bank setup links no bank account into an archived account until it is restored", async (t) => {
  const h = await linkedBank(t);
  const oldCashId = randomUUID();
  await h.run({
    type: "account.add",
    id: randomUUID(),
    accountId: oldCashId,
    name: "Old cash",
    kind: "cash",
    openingBalance: 0,
    date: `${h.startMonth}-01`,
  });
  await h.setStatus(oldCashId, "archived");
  h.bank.accounts = [
    ...h.bank.accounts,
    plaidAccount({
      account_id: "new-checking",
      name: "Second checking",
      mask: "4444",
      persistent_account_id: "persistent-new-checking",
      balances: { current: 0 },
    }),
  ];
  await h.api.budget.sync();
  const link = async () =>
    h.api.budget.setupBankAccounts({
      connectionId: h.connectionId,
      operationId: randomUUID(),
      expectedRevision: (await h.state()).revision,
      accounts: [
        {
          providerAccountId: "new-checking",
          name: "Second checking",
          expectedBalance: 0,
          existingAccountId: oldCashId,
          startDate: h.today,
        },
      ],
    });
  await assert.rejects(link(), {
    message: "Restore Old cash before linking a bank account to it.",
  });
  await h.setStatus(oldCashId, "active");
  assert.deepEqual((await link()).accountIds, [oldCashId]);
});

void test("an account excluded while the bank is still answering an update gets nothing new from that update", async (t) => {
  const h = await linkedBank(t);
  h.bank.balance("savings", 900);
  h.bank.happen({ added: [h.purchase("savings", "During the update")] });
  h.bank.duringAccounts = async () => {
    await h.setStatus(h.savingsId, "excluded");
  };
  await h.api.budget.sync();
  assert.deepEqual(await h.inbox(), []);
  assert.equal(
    (await h.state()).connections[0]!.accounts.find(
      (account) => account.accountId === "savings",
    )?.currentBalance,
    1000,
  );
});

void test("reconnecting the bank login refreshes its other accounts but not an excluded account's balance", async (t) => {
  const h = await linkedBank(t);
  await h.setStatus(h.savingsId, "excluded");
  h.bank.balance("checking", 480);
  h.bank.balance("savings", 900);
  await h.api.budget.plaidReconnect({ connectionId: h.connectionId });
  assert.deepEqual(
    Object.fromEntries(
      (await h.state()).connections[0]!.accounts.map((account) => [
        account.accountId,
        account.currentBalance,
      ]),
    ),
    { checking: 480, savings: 1000 },
  );
});

void test("an account whose bank stopped sharing it can still be excluded and restored", async (t) => {
  const h = await linkedBank(t);
  h.bank.accounts = [checking()];
  await h.api.budget.sync();
  await h.setStatus(h.savingsId, "excluded");
  await h.setStatus(h.savingsId, "active");
  assert.equal(
    (await h.state()).view!.accounts.find(
      (account) => account.id === h.savingsId,
    )?.inactive,
    undefined,
  );
});
