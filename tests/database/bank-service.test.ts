import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { afterEach, mock, type TestContext } from "node:test";

import {
  createDatabaseCaller as createCaller,
  databaseClientBuild,
} from "./fixtures";
import { createBudgetClient } from "../../src/components/sync/budget-client";
import { rejectImportChange } from "../../src/domain/bank-import-rejection";
import { READY_TO_ASSIGN } from "../../src/domain/transfers";
import { ObservedRevision } from "../../src/server/api/trpc";
import { toShellData } from "../../src/components/app-shell/model";
import { PrismaClient } from "../../src/generated/prisma";
import {
  execute,
  isCounterparty,
  type Transaction,
  type Book,
  type Command,
} from "../../src/domain/engine";
import { bookToRows, diffRows, rowsToBook } from "../../src/domain/rows";
import {
  applyTransactionSync,
  normalizePlaidTransaction,
} from "../../src/server/integrations/transactions";
import { assertDevelopmentDatabase } from "../../src/server/dev/development-database";
import {
  type BankMapping,
  bankImportFingerprint,
  openingSnapshot,
} from "../../src/server/services/bank-account-setup";
import type { ImportState } from "../../src/server/services/banks/inbox";
import { importStateChange } from "../../src/server/services/bank-import-rows";
import {
  bankAccountDetails,
  bankInbox,
  exchangeBankToken,
  linkBankToken,
  reconnectBank,
  resolveImport,
  syncBanks,
} from "../../src/server/services/banks";
import { recordBankWebhookReceipt } from "../../src/server/services/bank-provider-events";
import { respondToPlaidWebhook } from "../../src/server/plaid-webhook";
import { signedRequest, signingKey } from "../plaid-webhook-fixture";
import { onboard } from "../../src/server/services/household-operations";
import * as banks from "../../src/server/services/banks";
import { households } from "../../src/server/storage/households";
import {
  findOperation,
  loadRows,
  readHouseholdRevision,
  recentOperations,
  writeChangeSet,
} from "../../src/server/storage/rows";
import {
  decryptBankToken,
  encryptBankToken,
} from "../../src/server/token-crypto";
import { withPeople } from "../../src/domain/people";
import { personId, withPerson } from "../domain/fixtures/people";

// The bank service against a real household (ADR 0006): its import state
// and budget live in rows, with Plaid answered by fetch mocks.
assertDevelopmentDatabase(process.env);
const db = new PrismaClient();
const run = randomUUID();
const alice = `test-bank-service-alice-${run}`;
const bob = `test-bank-service-bob-${run}`;

const environmentKeys = [
  "PLAID_CLIENT_ID",
  "PLAID_SECRET",
  "PLAID_ENV",
  "PLAID_REDIRECT_URI",
  "BANK_TOKEN_ENCRYPTION_KEY",
  "APP_BASE_URL",
] as const;
const originalEnvironment = Object.fromEntries(
  environmentKeys.map((key) => [key, process.env[key]]),
);
afterEach(() => {
  mock.restoreAll();
  for (const key of environmentKeys) {
    const value = originalEnvironment[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const accountsResponse = () => ({
  accounts: [
    {
      account_id: "provider-checking",
      name: "Chase checking",
      official_name: null,
      mask: "1234",
      type: "depository",
      subtype: "checking",
      balances: {
        current: 123.45,
        available: 100,
        iso_currency_code: "USD",
        unofficial_currency_code: null,
      },
    },
  ],
  item: { institution_id: "ins-chase", institution_name: "Chase" },
});

const linkMetadata = (response = accountsResponse()) => ({
  institution: { institution_id: response.item.institution_id },
  accounts: response.accounts.map(({ account_id, name, mask }) => ({
    id: account_id,
    name,
    mask,
  })),
});

const requestUrl = (input: string | URL | Request) =>
  new URL(input instanceof Request ? input.url : input);

// A healthy Item, as /item/get reports it during every account update.
const itemResponse = () => ({
  item: { consent_expiration_time: null, error: null },
  status: {
    transactions: { last_successful_update: null, last_failed_update: null },
  },
});

/** Plaid answered by `answer`, with the Item's health read every update. */
function mockPlaid(
  answer: (
    url: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>,
) {
  return mock.method(
    globalThis,
    "fetch",
    async (url: string | URL | Request, init?: RequestInit) =>
      requestUrl(url).pathname === "/item/get"
        ? Response.json(itemResponse())
        : answer(url, init),
  );
}

function plaidRequests(fetcher: ReturnType<typeof mockPlaid>) {
  return fetcher.mock.calls.map(({ arguments: [url, init] }) => {
    const { access_token } = JSON.parse(init!.body as string) as {
      access_token?: string;
    };
    return [requestUrl(url).pathname, access_token];
  });
}

test.before(async () => {
  await db.user.createMany({
    data: [{ clerkUserId: alice }, { clerkUserId: bob }],
  });
});

// Each test starts Alice over with a new budget and bank connection.
async function startOver() {
  const memberships = await db.workspaceMember.findMany({
    where: { clerkUserId: { in: [alice, bob] } },
  });
  await db.workspace.deleteMany({
    where: { id: { in: memberships.map((member) => member.workspaceId) } },
  });
  await db.bankConnection.deleteMany({
    where: { clerkUserId: { in: [alice, bob] } },
  });
  await db.bankProviderEvent.deleteMany({
    where: { clerkUserId: { in: [alice, bob] } },
  });
}

test.after(async () => {
  await startOver();
  await db.user.deleteMany({ where: { clerkUserId: { in: [alice, bob] } } });
  await db.$disconnect();
});

async function harness() {
  process.env.PLAID_CLIENT_ID = "fixture-client";
  process.env.PLAID_SECRET = "fixture-secret";
  process.env.PLAID_ENV = "production";
  process.env.PLAID_REDIRECT_URI = "https://caishen.example/plaid/oauth";
  process.env.BANK_TOKEN_ENCRYPTION_KEY = "a".repeat(64);
  await startOver();
  await onboard(db, alice, {
    name: "Alice",
    month: "2026-10",
    timezone: "America/Los_Angeles",
  });
  const connection = await db.bankConnection.create({
    data: {
      id: `connection-${randomUUID()}`,
      clerkUserId: alice,
      itemId: `item-${randomUUID()}`,
      encryptedToken: encryptBankToken("private-access-token", alice),
      imports: {},
      accountMappings: {},
      error: "Reconnect your bank",
    },
  });
  const workspaceId = (await readHouseholdRevision(db, alice))!.workspaceId;
  const write = async (
    change: Pick<ReturnType<typeof diffRows>, "before" | "after">,
  ) => {
    if (!change.after.length) return;
    const operationId = randomUUID();
    await writeChangeSet(db, {
      workspaceId,
      baseRevision: (await readHouseholdRevision(db, alice))!.revision,
      changeSet: { ...change, operationId, revision: 0 },
      operation: {
        actorId: alice,
        source: "user",
        type: "test.setup",
        inputHash: operationId,
        command: null,
      },
    });
  };
  const household = async () => (await households.load(db, alice))!;
  const api = createCaller({
    db,
    userId: alice,
    headers: new Headers(),
    revision: new ObservedRevision(),
  });
  const state = () => api.budget.state({ month: "2026-10" });
  return {
    db,
    api,
    connection,
    state,
    transport: { execute: api.budget.execute, pull: api.sync.pull },
    sync: async () => {
      const { imported, updated, outcomes } = await syncBanks(db, alice);
      assert.deepEqual(outcomes, [
        { connectionId: connection.id, kind: "synced" },
      ]);
      return { imported, updated };
    },
    details: async () =>
      (await state()).connections.find((item) => item.id === connection.id)!,
    book: async () => rowsToBook(await loadRows(db, workspaceId)),
    setBook: async (book: Book) =>
      write(
        diffRows(
          (await loadRows(db, workspaceId)).filter(
            (row) => row.table !== "bankImport",
          ),
          bookToRows(book),
        ),
      ),
    setImports: async (state: Partial<ImportState>) => {
      const { records, resolved, errors, reviews, ...details } = state;
      await write(
        importStateChange((await household()).rows, alice, connection.id, {
          records: records ?? [],
          resolved: resolved ?? {},
          errors: errors ?? {},
          reviews: reviews ?? {},
        }),
      );
      await db.bankConnection.update({
        where: { id: connection.id },
        data: { imports: details },
      });
    },
    setMappings: async (mappings: Record<string, BankMapping>) => {
      await db.bankConnection.update({
        where: { id: connection.id },
        data: { accountMappings: mappings },
      });
    },
    saved: () =>
      db.bankConnection.findUniqueOrThrow({ where: { id: connection.id } }),
    revision: async () => (await state()).revision,
  };
}

void test("stored disconnected connections remain readable without contacting the bank", async () => {
  const h = await linkedHarness();
  const disconnectedAt = "2026-10-24T12:00:00.000Z";
  await h.setImports({ disconnectedAt, accounts: [] });
  await db.bankConnection.update({
    where: { id: h.connection.id },
    data: { encryptedToken: "", error: null },
  });
  const fetcher = mockPlaid(async () => {
    throw new Error("Disconnected banks must not be contacted");
  });
  const before = await h.state();
  assert.equal(before.connections[0]!.disconnectedAt, disconnectedAt);
  assert.deepEqual(await syncBanks(db, alice), {
    imported: 0,
    updated: 0,
    outcomes: [{ connectionId: h.connection.id, kind: "skipped" }],
  });
  await assert.rejects(
    linkBankToken(db, alice, h.connection.id),
    /link again/i,
  );
  await assert.rejects(
    reconnectBank(db, alice, h.connection.id),
    /link again/i,
  );
  const after = await h.state();
  assert.deepEqual(after.view, before.view);
  assert.equal(after.connections[0]!.error, null);
  assert.equal(fetcher.mock.callCount(), 0);
});

void test("bank update Link tokens and completion enforce connection ownership before accessing Plaid", async () => {
  const h = await harness();
  const before = await h.details();
  const fetcher = mockPlaid(async () => {
    throw new Error("Provider must not be called");
  });
  await assert.rejects(linkBankToken(h.db, bob, h.connection.id), {
    code: "NOT_FOUND",
  });
  await assert.rejects(reconnectBank(h.db, bob, h.connection.id), {
    code: "NOT_FOUND",
  });
  assert.equal(fetcher.mock.callCount(), 0);
  assert.deepEqual(await h.details(), before);
});

const plaidTransaction = (overrides: Record<string, unknown> = {}) => ({
  transaction_id: "usd-coffee",
  account_id: "provider-checking",
  pending_transaction_id: null,
  pending: false,
  amount: 4.5,
  iso_currency_code: "USD",
  unofficial_currency_code: null,
  date: "2026-10-20",
  authorized_date: null,
  name: "Coffee shop",
  merchant_name: null,
  ...overrides,
});

const importFact = (id: string, pending = false) =>
  normalizePlaidTransaction(
    plaidTransaction({ transaction_id: id, amount: 20, pending }),
  );

function importRecords(
  connectionId: string,
  ...added: ReturnType<typeof importFact>[]
) {
  return applyTransactionSync(
    [],
    { added, modified: [], removed: [] },
    connectionId,
  ).records;
}

const storedChecking = (name: string) => ({
  accountId: "provider-checking",
  name,
  officialName: null,
  mask: "1234",
  type: "depository",
  subtype: "checking",
  currency: "USD",
  currentBalance: 100,
  availableBalance: 100,
});

async function linkedHarness() {
  const h = await harness();
  let book = execute(await h.book(), alice, {
    type: "account.add",
    id: "cash",
    accountId: "cash",
    name: "Checking",
    kind: "cash",
    openingBalance: 10000,
    date: "2026-10-01",
  });
  book = execute(book, alice, {
    type: "category.add",
    id: "category",
    categoryId: "dining",
    name: "Dining",
  });
  await h.setBook(book);
  await h.setMappings({
    "provider-checking": { accountId: "cash", startDate: "2026-10-01" },
  });
  return h;
}

void test("account revocation preserves existing inbox activity, blocks new imports, and permits re-sharing", async () => {
  const h = await linkedHarness();
  const [record] = importRecords(
    h.connection.id,
    importFact("before-revocation"),
  );
  assert.ok(record);
  await h.setImports({
    records: [record],
    accounts: [storedChecking("Checking")],
    synchronizedAccountIds: ["provider-checking"],
  });
  await h.state();
  const before = await bankInbox(db, alice);
  assert.deepEqual(
    before.map((item) => item.logicalId),
    [record.id],
  );
  const budgetBefore = await h.book();
  const key = signingKey("revocation-key");
  const now = new Date();
  const response = await respondToPlaidWebhook(
    signedRequest(
      JSON.stringify({
        webhook_type: "ITEM",
        webhook_code: "USER_ACCOUNT_REVOKED",
        item_id: h.connection.itemId,
        account_id: "provider-checking",
        environment: "sandbox",
      }),
      key.privateKey,
      { keyId: key.key.kid, issuedAt: Math.floor(now.getTime() / 1000) },
    ),
    {
      db,
      fetchKey: async () => key.key,
      now: () => now,
      schedule: () => assert.fail("revocation must not schedule a refresh"),
    },
  );
  assert.equal(response.status, 200);
  let shared = false;
  const raw = (id: string, amount: unknown = 30) =>
    plaidTransaction({
      transaction_id: id,
      amount,
      date: "2026-10-21",
      name: "New purchase",
    });
  mockPlaid(async (url) => {
    if (requestUrl(url).pathname === "/accounts/get")
      return Response.json({
        ...accountsResponse(),
        accounts: shared ? accountsResponse().accounts : [],
      });
    return Response.json({
      added: [
        raw("after-revocation"),
        ...(shared ? [] : [raw("invalid-revoked", "bad")]),
      ],
      modified: [],
      removed: [],
      accounts: shared ? accountsResponse().accounts : [],
      next_cursor: shared ? "re-granted" : "revoked-update",
      has_more: false,
      transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
    });
  });
  await h.api.budget.sync();
  assert.deepEqual(await bankInbox(db, alice), before);
  assert.deepEqual(await h.book(), budgetBefore);
  const revoked = await h.details();
  assert.deepEqual(revoked.revokedAccountIds, ["provider-checking"]);
  assert.equal(revoked.status, "connected");
  await h.api.budget.resolveImport({
    connectionId: h.connection.id,
    logicalId: record.id,
    expectedFingerprint: bankImportFingerprint(record),
    expectedRevision: await h.revision(),
    command: {
      type: "transaction.upsert",
      id: randomUUID(),
      transactionId: "reviewed-before-revocation",
      accountId: "cash",
      date: "2026-10-20",
      amount: -2000,
      payee: "Coffee shop",
      categoryId: "dining",
      status: "posted",
    },
  });
  assert.equal((await bankInbox(db, alice)).length, 0);
  shared = true;
  await h.api.budget.sync();
  assert.equal((await h.details()).revokedAccountIds, undefined);
  assert.deepEqual(
    (await bankInbox(db, alice)).map((item) => item.logicalId),
    [`plaid:${h.connection.id}:after-revocation`],
  );
  assert.equal(
    (await h.book()).budgets[alice]!.accounts.length,
    budgetBefore.budgets[alice]!.accounts.length,
  );
});

type Harness = Awaited<ReturnType<typeof harness>>;

async function recordPurchase(h: Harness, transactionId = "history") {
  await h.setBook(
    execute(await h.book(), alice, {
      type: "transaction.upsert",
      id: randomUUID(),
      transactionId,
      accountId: "cash",
      date: "2026-10-10",
      amount: -500,
      payee: "Recorded purchase",
      categoryId: "dining",
      status: "posted",
    }),
  );
}

async function reconcileChecking(h: Harness, date: string) {
  await h.setBook(
    execute(await h.book(), alice, {
      type: "account.reconcile",
      id: randomUUID(),
      accountId: "cash",
      date,
      balance: 9500,
    }),
  );
}

void test("disconnecting a bank preserves the account, reviewed history, and outstanding imports", async () => {
  const h = await linkedHarness();
  const [record] = importRecords(h.connection.id, importFact("outstanding"));
  assert.ok(record);
  await h.setImports({
    records: [record],
    institutionId: "ins-chase",
    institutionName: "Chase",
    accounts: [],
  });
  await recordPurchase(h);
  const before = await h.state();
  const beforeInbox = await bankInbox(db, alice);
  assert.deepEqual(
    beforeInbox.map((item) => item.logicalId),
    [record.id],
  );
  const fetcher = mockPlaid(async () => Response.json({ removed: true }));
  const input = {
    connectionId: h.connection.id,
    operationId: randomUUID(),
    expectedRevision: before.revision,
  };
  await h.api.budget.disconnectBank(input);
  await h.api.budget.disconnectBank(input);
  const after = await h.state();
  assert.deepEqual(after.view!.budget.accounts, before.view!.budget.accounts);
  assert.deepEqual(
    after.view!.budget.transactions,
    before.view!.budget.transactions,
  );
  assert.deepEqual(await bankInbox(db, alice), beforeInbox);
  assert.ok(after.connections[0]!.disconnectedAt);
  assert.equal(after.connections[0]!.status, "disconnected");
  assert.equal((await h.saved()).encryptedToken, "");
  const removal = [["/item/remove", "private-access-token"]];
  assert.deepEqual(plaidRequests(fetcher), removal);
  await h.api.budget.sync();
  assert.deepEqual(plaidRequests(fetcher), removal);
});

// November in UTC, still October 31 in the budget's Los Angeles timezone.
function pinSetupDay(t: TestContext) {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-11-01T03:00:00Z"),
  });
}

for (const mode of [
  "disconnected",
  "unavailable",
  "renamed",
  "revoked",
] as const)
  void test(`relinking a ${mode} account preserves its reconciled history and excludes the replacement's historical imports`, async (t) => {
    pinSetupDay(t);
    const h = await linkedHarness();
    const today = "2026-10-31";
    let replacement = false;
    let later = false;
    const response = () => ({
      ...accountsResponse(),
      accounts: [
        {
          ...accountsResponse().accounts[0]!,
          name:
            replacement && mode === "renamed"
              ? "Chase checking renamed"
              : "Chase checking",
          account_id: replacement
            ? "replacement-checking"
            : "provider-checking",
          balances: {
            ...accountsResponse().accounts[0]!.balances,
            current: later ? 93 : 95,
          },
        },
      ],
    });
    mockPlaid(async (url: string | URL | Request) => {
      switch (requestUrl(url).pathname) {
        case "/item/remove":
          return Response.json({ removed: true });
        case "/item/public_token/exchange":
          return Response.json({
            access_token: "replacement-token",
            item_id: `replacement-${run}`,
          });
        case "/accounts/get":
          return Response.json(response());
        case "/transactions/sync":
          return Response.json({
            added: [
              plaidTransaction({
                transaction_id: later ? "new-purchase" : "replacement-history",
                account_id: "replacement-checking",
                amount: later ? 2 : 5,
                date: later ? today : "2026-10-10",
                name: later ? "New purchase" : "Recorded purchase",
              }),
            ],
            modified: [],
            removed: [],
            accounts: response().accounts,
            has_more: false,
            next_cursor: later ? "later" : "replacement",
            transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
          });
        default:
          throw new Error("Unexpected provider request");
      }
    });
    await reconnectBank(db, alice, h.connection.id);
    await recordPurchase(h);
    await reconcileChecking(h, today);
    const before = (await h.state()).view!.budget;
    if (mode === "disconnected")
      await h.api.budget.disconnectBank({
        connectionId: h.connection.id,
        operationId: randomUUID(),
        expectedRevision: await h.revision(),
      });
    if (mode === "revoked")
      await db.bankConnection.update({
        where: { id: h.connection.id },
        data: { status: "revoked" },
      });
    replacement = true;
    const linked =
      mode === "disconnected" || mode === "revoked"
        ? await h.api.budget.plaidExchange({
            publicToken: "replacement-public",
            metadata: linkMetadata(response()),
          })
        : await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
    await h.api.budget.sync();
    const selected = {
      providerAccountId: "replacement-checking",
      name: "Checking",
      expectedBalance: 95,
    };
    await assert.rejects(
      h.api.budget.setupBankAccounts({
        connectionId: linked.id,
        operationId: randomUUID(),
        expectedRevision: await h.revision(),
        accounts: [selected],
      }),
      /existing.*account|already added/i,
    );
    const input = {
      connectionId: linked.id,
      operationId: randomUUID(),
      expectedRevision: await h.revision(),
      accounts: [{ ...selected, existingAccountId: "cash" }],
    };
    await h.api.budget.setupBankAccounts(input);
    await h.api.budget.setupBankAccounts(input);
    const after = (await h.state()).view!.budget;
    assert.deepEqual(after.accounts, before.accounts);
    assert.deepEqual(after.transactions, before.transactions);
    assert.deepEqual(await bankInbox(db, alice), []);
    if (mode !== "disconnected" && mode !== "revoked")
      assert.deepEqual(
        (await h.details()).accounts.map((account) => account.accountId),
        ["replacement-checking"],
        "retired provider identity must not be offered as another account",
      );
    later = true;
    await h.api.budget.sync();
    const inbox = await bankInbox(db, alice);
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0]!.accountId, "cash");
    assert.equal(inbox[0]!.amount, -200);
  });

async function assertRecoveryRequiresReconciliation(
  h: Harness,
  connectionId: string,
  selected: {
    providerAccountId: string;
    name: string;
    expectedBalance: number;
  },
) {
  const expectedRevision = await h.revision();
  const attempt = (existingAccountId?: string) =>
    h.api.budget.setupBankAccounts({
      connectionId,
      operationId: randomUUID(),
      expectedRevision,
      accounts: [{ ...selected, existingAccountId }],
    });
  await assert.rejects(attempt(), /existing.*account/i);
  await assert.rejects(attempt("cash"), /reconcile/i);
}

void test("recovery with missing bank identifiers requires an explicit existing account and reconciliation", async () => {
  const h = await linkedHarness();
  await h.setImports({
    disconnectedAt: new Date().toISOString(),
    institutionId: "ins-chase",
    institutionName: "Chase",
    accounts: [
      {
        accountId: "provider-checking",
        name: "Chase checking",
        officialName: null,
        mask: null,
        type: "depository",
        subtype: "checking",
        currentBalance: 100,
        availableBalance: null,
        currency: "USD",
      },
    ],
  });
  const response = {
    ...accountsResponse(),
    accounts: [
      {
        ...accountsResponse().accounts[0]!,
        account_id: "unknown-checking",
        mask: null,
        balances: { ...accountsResponse().accounts[0]!.balances, current: 100 },
      },
    ],
  };
  mockPlaid(async (url: string | URL | Request) => {
    switch (requestUrl(url).pathname) {
      case "/item/public_token/exchange":
        return Response.json({
          access_token: "new-token",
          item_id: `unknown-${run}`,
        });
      case "/accounts/get":
        return Response.json(response);
      case "/transactions/sync":
        return Response.json({
          added: [],
          modified: [],
          removed: [],
          accounts: response.accounts,
          next_cursor: "unknown",
          has_more: false,
          transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
        });
      default:
        throw new Error("Unexpected provider request");
    }
  });
  const linked = await h.api.budget.plaidExchange({
    publicToken: "public-unknown",
    metadata: {
      institution: { institution_id: "ins-chase" },
      accounts: [
        { id: "unknown-checking", name: "Chase checking", mask: null },
      ],
    },
  });
  await h.api.budget.sync();
  const selected = {
    providerAccountId: "unknown-checking",
    name: "Checking",
    expectedBalance: 100,
  };
  await assertRecoveryRequiresReconciliation(h, linked.id, selected);
  assert.equal(
    (await h.state()).view!.budget.accounts.filter(
      (account) => account.kind === "cash",
    ).length,
    1,
  );
});

void test("a disconnected bank requires fresh Link rather than update mode", async () => {
  const h = await linkedHarness();
  const fetcher = mockPlaid(async () => Response.json({ removed: true }));
  await h.api.budget.disconnectBank({
    connectionId: h.connection.id,
    operationId: randomUUID(),
    expectedRevision: await h.revision(),
  });
  await assert.rejects(
    h.api.budget.plaidLinkToken({ connectionId: h.connection.id }),
    /link again/i,
  );
  await assert.rejects(
    h.api.budget.plaidReconnect({ connectionId: h.connection.id }),
    /link again/i,
  );
  assert.equal(fetcher.mock.callCount(), 1);
});

async function duplicateCardLedger() {
  const h = await linkedHarness();
  let book = await h.book();
  for (const [accountId, name, openingBalance] of [
    ["original-gold", "Gold", -43508],
    ["duplicate-gold", "Gold", -43508],
    ["personal-platinum", "Platinum", -23721],
  ] as const)
    book = execute(book, alice, {
      type: "account.add",
      id: randomUUID(),
      accountId,
      name,
      openingBalance,
      kind: "credit",
      date: "2026-10-01",
    });
  await h.setBook(book);
  const card = (
    accountId: string,
    name: string,
    mask: string,
    currentBalance: number,
  ) => ({
    accountId,
    name,
    mask,
    type: "credit",
    subtype: "credit card",
    currency: "USD",
    currentBalance,
    availableBalance: null,
    officialName: null,
  });
  const old = card("old-gold", "Gold", "1001", 435.08);
  const gold = card("new-gold", "Gold", "1001", 435.08);
  const platinum = card("new-platinum", "Platinum", "1007", 237.21);
  return { h, old, gold, platinum };
}

async function duplicatedCards() {
  const { h, old, gold, platinum } = await duplicateCardLedger();
  await h.setImports({
    institutionId: "ins-amex",
    institutionName: "Amex",
    accounts: [old],
    transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
    synchronizedAccountIds: [old.accountId],
  });
  await h.setMappings({
    "old-gold": { accountId: "original-gold", startDate: "2026-10-01" },
  });
  const replacement = await db.bankConnection.create({
    data: {
      clerkUserId: alice,
      itemId: `replacement-${randomUUID()}`,
      encryptedToken: encryptBankToken("replacement-access", alice),
      lastSyncedAt: new Date(),
      imports: {
        institutionId: "ins-amex",
        institutionName: "Amex",
        accounts: [gold, platinum],
        transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
        synchronizedAccountIds: [gold.accountId, platinum.accountId],
      },
      accountMappings: {
        "new-gold": { accountId: "duplicate-gold", startDate: "2026-10-01" },
        "new-platinum": {
          accountId: "personal-platinum",
          startDate: "2026-10-01",
        },
      },
    },
  });
  return {
    ...h,
    replacement,
    selection: {
      retiredConnectionId: h.connection.id,
      replacementConnectionId: replacement.id,
    },
  };
}

/** An Amex card as a live /accounts/get reports it. */
const liveCard = (
  accountId: string,
  name: string,
  mask: string,
  current: number,
  currency = "USD",
) => ({
  account_id: accountId,
  name,
  official_name: null,
  mask,
  type: "credit",
  subtype: "credit card",
  balances: {
    current,
    available: null,
    iso_currency_code: currency,
    unofficial_currency_code: null,
  },
});

const amex = { institution_id: "ins-amex", institution_name: "Amex" };

// The replacement Item, live, as duplicatedCards saved it.
const replacementLive = {
  item: amex,
  accounts: [
    liveCard("new-gold", "Gold", "1001", 435.08),
    liveCard("new-platinum", "Platinum", "1007", 237.21),
  ],
};

function mockRepairPlaid(accounts: unknown, status = 200) {
  return mockPlaid(async (url) => {
    const path = requestUrl(url).pathname;
    if (path === "/accounts/get") return Response.json(accounts, { status });
    if (path === "/item/remove")
      return Response.json({ request_id: "remove-request" });
    throw new Error("Unexpected provider request");
  });
}

async function sameConnectionDuplicateCards() {
  const { h, old, gold } = await duplicateCardLedger();
  const records = importRecords(h.connection.id, {
    ...importFact("kept-card-import"),
    providerAccountId: "old-gold",
  });
  await h.setImports({
    institutionId: "ins-amex",
    institutionName: "Amex",
    accounts: [old, gold],
    transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
    synchronizedAccountIds: ["old-gold", "new-gold"],
    records,
  });
  await h.setMappings({
    "old-gold": { accountId: "original-gold", startDate: "2026-10-01" },
    "new-gold": { accountId: "duplicate-gold", startDate: "2026-10-01" },
  });
  await db.bankConnection.update({
    where: { id: h.connection.id },
    data: { lastSyncedAt: new Date() },
  });
  await h.setBook(
    execute(await h.book(), alice, {
      type: "transaction.upsert",
      id: randomUUID(),
      transactionId: "kept-history",
      accountId: "original-gold",
      date: "2026-10-10",
      amount: -500,
      payee: "Recorded purchase",
      categoryId: "dining",
      status: "posted",
    }),
  );
  return {
    ...h,
    selection: {
      connectionId: h.connection.id,
      keepProviderAccountId: "old-gold",
      removeProviderAccountId: "new-gold",
    },
  };
}

// The same-connection Item, live: the original Gold and its duplicate.
const sameConnectionLive = {
  item: amex,
  accounts: [
    liveCard("old-gold", "Gold", "1001", 435.08),
    liveCard("new-gold", "Gold", "1001", 435.08),
  ],
};

void test("same-connection repair retires only the unused duplicate and preserves imports and kept history", async () => {
  const h = await sameConnectionDuplicateCards();
  const before = await h.state();
  assert.deepEqual(
    before.imports.map((item) => item.logicalId),
    [`plaid:${h.connection.id}:kept-card-import`],
  );
  const fetcher = mockRepairPlaid(sameConnectionLive);
  const plan = await banks.previewDuplicateBankRepair(db, alice, h.selection);
  assert.deepEqual(plan.accounts, [
    {
      name: "Gold",
      keepAccountId: "original-gold",
      removeAccountId: "duplicate-gold",
      keepAccountName: "Gold",
      removeAccountName: "Gold",
      keepProviderAccountId: "old-gold",
      removeProviderAccountId: "new-gold",
      keepMask: "1001",
      removeMask: "1001",
    },
  ]);
  assert.equal(plan.retiredImportCount, 0);
  const result = await banks.repairDuplicateBankAccounts(db, alice, {
    ...h.selection,
    operationId: randomUUID(),
    expectedPlanHash: plan.hash,
  });
  const after = await h.state();
  assert.deepEqual(
    after.view!.budget.accounts,
    before.view!.budget.accounts.filter(
      (account) => account.id !== "duplicate-gold",
    ),
  );
  assert.deepEqual(
    after.view!.budget.transactions,
    before.view!.budget.transactions.filter(
      ({ accountId }) => accountId !== "duplicate-gold",
    ),
  );
  assert.deepEqual(
    after.view!.budget.categories,
    before.view!.budget.categories.filter(
      (category) => category.pairedAccountId !== "duplicate-gold",
    ),
  );
  assert.deepEqual(after.imports, before.imports);
  assert.deepEqual(after.connections[0]!.accountMappings, {
    "old-gold": { accountId: "original-gold", startDate: "2026-10-01" },
  });
  assert.ok(
    result.changeSet?.after.some(
      (row) => row.table === "account" && row.deleted,
    ),
  );
  assert.ok(
    result.changeSet?.after.every(
      (row) =>
        row.deleted &&
        (row.table === "account" ||
          row.table === "category" ||
          row.table === "transaction" ||
          row.table === "transactionHistory"),
    ),
  );
  const providerRows = await db.bankAccount.findMany({
    where: { connectionId: h.connection.id },
    include: { link: true },
  });
  const kept = providerRows.find(
    (row) => row.providerAccountId === "old-gold",
  )!;
  const removed = providerRows.find(
    (row) => row.providerAccountId === "new-gold",
  )!;
  assert.equal(removed.status, "retired");
  assert.equal(removed.supersededById, kept.id);
  assert.ok(removed.link!.unlinkedAt);
  assert.equal(
    providerRows.filter((row) => row.link && !row.link.unlinkedAt).length,
    1,
  );
  assert.deepEqual(plaidRequests(fetcher), [
    ["/accounts/get", "private-access-token"],
  ]);
});

void test("same-connection repair requires the current provider preview and retries one operation only once", async () => {
  const h = await sameConnectionDuplicateCards();
  await bankInbox(db, alice);
  const fetcher = mockRepairPlaid(sameConnectionLive);
  const plan = await banks.previewDuplicateBankRepair(db, alice, h.selection);
  await db.bankAccount.update({
    where: {
      connectionId_providerAccountId: {
        connectionId: h.connection.id,
        providerAccountId: "new-gold",
      },
    },
    data: { name: "Gold duplicate renamed" },
  });
  const before = await h.state();
  const input = {
    ...h.selection,
    operationId: randomUUID(),
    expectedPlanHash: plan.hash,
  };
  await assert.rejects(
    banks.repairDuplicateBankAccounts(db, alice, input),
    /plan changed/i,
  );
  assert.deepEqual(await h.state(), before);
  assert.deepEqual(plaidRequests(fetcher), []);
  const fresh = await banks.previewDuplicateBankRepair(db, alice, h.selection);
  input.expectedPlanHash = fresh.hash;
  const result = await banks.repairDuplicateBankAccounts(db, alice, input);
  const retry = await banks.repairDuplicateBankAccounts(db, alice, input);
  assert.equal(retry.revision, result.revision);
  assert.equal((await h.state()).revision, result.revision);
  assert.deepEqual(plaidRequests(fetcher), [
    ["/accounts/get", "private-access-token"],
  ]);
});

void test("same-connection repair refuses transaction, reconciliation, assignment, and reviewed-import activity on the removed account", async () => {
  for (const [activity, refusal] of [
    ["transaction", /duplicate starting balances disagree/],
    ["reconciliation", /duplicate starting balances disagree/],
    ["assignment", /budget activity/],
    ["resolution", /has review evidence/],
    ["review", /has review evidence/],
  ] as const) {
    const h = await sameConnectionDuplicateCards();
    if (activity === "transaction")
      await h.setBook(
        execute(await h.book(), alice, {
          type: "transaction.upsert",
          id: randomUUID(),
          transactionId: "duplicate-history",
          accountId: "duplicate-gold",
          date: "2026-10-10",
          amount: -500,
          payee: "Duplicate card purchase",
          categoryId: "dining",
          status: "posted",
        }),
      );
    if (activity === "reconciliation")
      await h.setBook(
        execute(await h.book(), alice, {
          type: "account.reconcile",
          id: randomUUID(),
          accountId: "duplicate-gold",
          date: "2026-10-24",
          balance: -43508,
        }),
      );
    if (activity === "assignment") {
      const category = (await h.state()).view!.budget.categories.find(
        (item) => item.pairedAccountId === "duplicate-gold",
      )!;
      await h.setBook(
        execute(await h.book(), alice, {
          type: "assign.set",
          id: randomUUID(),
          categoryId: category.id,
          month: "2026-10",
          amount: 100,
        }),
      );
    }
    if (activity === "review" || activity === "resolution") {
      // Pre-start activity has no outstanding inbox item to block repair first.
      const [record] = importRecords(h.connection.id, {
        ...importFact("reviewed-duplicate"),
        providerAccountId: "new-gold",
        date: "2026-09-30",
      });
      assert.ok(record);
      await h.setImports({
        ...bankAccountDetails((await h.saved()).imports),
        records: [record],
        resolved:
          activity === "resolution"
            ? {
                [record.id]: {
                  fingerprint: bankImportFingerprint(record),
                  ignored: true,
                  decidedAt: "2026-10-24T12:00:00Z",
                },
              }
            : {},
        reviews:
          activity === "review"
            ? {
                [record.id]: [
                  { message: "Operator reviewed this duplicate import" },
                ],
              }
            : {},
      });
    }
    const before = await h.state();
    const fetcher = mockPlaid(async () => {
      throw new Error("Unsafe repair must not contact Plaid");
    });
    await assert.rejects(
      banks.previewDuplicateBankRepair(db, alice, h.selection),
      refusal,
      activity,
    );
    assert.deepEqual(await h.state(), before, activity);
    assert.equal(fetcher.mock.callCount(), 0);
    mock.restoreAll();
  }
});

void test("same-connection repair refuses provider changes while its live check is pending", async () => {
  const h = await sameConnectionDuplicateCards();
  const before = await h.state();
  const plan = await banks.previewDuplicateBankRepair(db, alice, h.selection);
  mockPlaid(async (url) => {
    if (requestUrl(url).pathname !== "/accounts/get")
      throw new Error("Unexpected provider request");
    await db.bankAccount.update({
      where: {
        connectionId_providerAccountId: {
          connectionId: h.connection.id,
          providerAccountId: "new-gold",
        },
      },
      data: { name: "Changed during live check" },
    });
    return Response.json(sameConnectionLive);
  });
  await assert.rejects(
    banks.repairDuplicateBankAccounts(db, alice, {
      ...h.selection,
      operationId: randomUUID(),
      expectedPlanHash: plan.hash,
    }),
    /A bank connection changed/,
  );
  const after = await h.state();
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.view, before.view);
  assert.deepEqual(after.imports, before.imports);
  assert.deepEqual(
    after.connections[0]!.accountMappings,
    before.connections[0]!.accountMappings,
  );
});

void test("duplicate repair preview leaves legacy links untouched until the bank inbox migrates them", async () => {
  const h = await duplicatedCards();
  const connections = () =>
    db.bankConnection.findMany({
      where: { clerkUserId: alice },
      include: {
        bankAccounts: { include: { link: true }, orderBy: { id: "asc" } },
      },
      orderBy: { id: "asc" },
    });
  const legacy = await connections();
  assert.equal(legacy.flatMap((item) => item.bankAccounts).length, 0);
  await assert.rejects(
    banks.previewDuplicateBankRepair(db, alice, {
      ...h.selection,
      replacementConnectionId: h.connection.id,
    }),
    /two different connections/,
  );
  assert.deepEqual(await connections(), legacy);
  await assert.rejects(
    banks.previewDuplicateBankRepair(db, alice, h.selection),
    /bank inbox.*preview/i,
  );
  assert.deepEqual(await connections(), legacy);

  await bankInbox(db, alice);
  const migrated = await connections();
  assert.equal(migrated.flatMap((item) => item.bankAccounts).length, 3);
  const plan = await banks.previewDuplicateBankRepair(db, alice, h.selection);
  assert.equal(plan.accounts[0]!.removeAccountId, "duplicate-gold");
  assert.deepEqual(await connections(), migrated);

  // Another connection can still have a saved link without a provider row.
  await db.bankConnection.create({
    data: {
      clerkUserId: alice,
      itemId: randomUUID(),
      encryptedToken: "unused",
      imports: {},
      accountMappings: {
        "third-gold": { accountId: "duplicate-gold", startDate: "2026-10-01" },
      },
    },
  });
  const withConflict = await connections();
  await assert.rejects(
    banks.previewDuplicateBankRepair(db, alice, h.selection),
    /Another bank connection uses these accounts/,
  );
  assert.deepEqual(await connections(), withConflict);
});

void test("repairing untouched duplicate cards keeps the original accounts and the newly discovered Platinum", async () => {
  const h = await duplicatedCards();
  const before = (await h.state()).view!.budget;
  const fetcher = mockRepairPlaid(replacementLive);
  const plan = await banks.previewDuplicateBankRepair(db, alice, h.selection);
  assert.equal(plan.accounts.length, 1);
  assert.equal(plan.accounts[0]!.keepAccountId, "original-gold");
  assert.equal(plan.accounts[0]!.removeAccountId, "duplicate-gold");
  assert.deepEqual(plaidRequests(fetcher), []);
  const input = {
    ...h.selection,
    operationId: randomUUID(),
    expectedPlanHash: plan.hash,
  };
  await banks.repairDuplicateBankAccounts(db, alice, input);
  await banks.repairDuplicateBankAccounts(db, alice, input);
  const after = await h.state();
  assert.deepEqual(
    after.view!.budget.accounts,
    before.accounts.filter((account) => account.id !== "duplicate-gold"),
  );
  assert.deepEqual(
    after.view!.budget.transactions,
    before.transactions.filter(
      ({ accountId }) => accountId !== "duplicate-gold",
    ),
  );
  assert.equal(
    after.view!.budget.categories.some(
      (category) => category.pairedAccountId === "duplicate-gold",
    ),
    false,
  );
  assert.equal(after.connections.length, 1);
  assert.equal(after.connections[0]!.id, h.replacement.id);
  assert.deepEqual(after.connections[0]!.accountMappings, {
    "new-gold": { accountId: "original-gold", startDate: "2026-10-01" },
    "new-platinum": { accountId: "personal-platinum", startDate: "2026-10-01" },
  });
  assert.deepEqual(plaidRequests(fetcher), [
    ["/accounts/get", "replacement-access"],
    ["/item/remove", "private-access-token"],
  ]);
});

for (const [change, live] of [
  [
    "a different balance",
    {
      item: amex,
      accounts: [
        liveCard("new-gold", "Gold", "1001", 400),
        liveCard("new-platinum", "Platinum", "1007", 237.21),
      ],
    },
  ],
  [
    "a different currency",
    {
      item: amex,
      accounts: [
        liveCard("new-gold", "Gold", "1001", 435.08, "CAD"),
        liveCard("new-platinum", "Platinum", "1007", 237.21),
      ],
    },
  ],
  [
    "a missing account",
    {
      item: amex,
      accounts: [liveCard("new-platinum", "Platinum", "1007", 237.21)],
    },
  ],
  [
    "a different institution",
    {
      item: { institution_id: "ins-chase", institution_name: "Chase" },
      accounts: [
        liveCard("new-gold", "Gold", "1001", 435.08),
        liveCard("new-platinum", "Platinum", "1007", 237.21),
      ],
    },
  ],
] as const)
  void test(`duplicate repair keeps both connections when the replacement now reports ${change}`, async () => {
    const h = await duplicatedCards();
    const before = await h.state();
    const plan = await banks.previewDuplicateBankRepair(db, alice, h.selection);
    const fetcher = mockRepairPlaid(live);
    await assert.rejects(
      banks.repairDuplicateBankAccounts(db, alice, {
        ...h.selection,
        operationId: randomUUID(),
        expectedPlanHash: plan.hash,
      }),
      /replacement bank accounts changed\. Sync and preview the repair again/,
    );
    assert.deepEqual(plaidRequests(fetcher), [
      ["/accounts/get", "replacement-access"],
    ]);
    assert.deepEqual(await h.state(), before);
  });

void test("duplicate repair refuses a replacement without a matching balance and history snapshot", async () => {
  const h = await duplicatedCards();
  await db.bankConnection.update({
    where: { id: h.replacement.id },
    data: {
      imports: {
        ...bankAccountDetails(h.replacement.imports),
        synchronizedAccountIds: [],
      },
    },
  });
  const before = await h.state();
  const fetcher = mockPlaid(async () => {
    throw new Error("Must not revoke an unsafe replacement");
  });
  await assert.rejects(
    banks.previewDuplicateBankRepair(db, alice, h.selection),
    /matching balance.*history/i,
  );
  assert.equal(fetcher.mock.callCount(), 0);
  assert.deepEqual(await h.state(), before);
});

void test("duplicate repair keeps the old connection when the replacement cannot be reached", async () => {
  const h = await duplicatedCards();
  const before = await h.state();
  const fetcher = mockRepairPlaid({ error_code: "INSTITUTION_DOWN" }, 503);
  const plan = await banks.previewDuplicateBankRepair(db, alice, h.selection);
  await assert.rejects(
    banks.repairDuplicateBankAccounts(db, alice, {
      ...h.selection,
      operationId: randomUUID(),
      expectedPlanHash: plan.hash,
    }),
    { code: "INSTITUTION_DOWN" },
  );
  assert.deepEqual(plaidRequests(fetcher), [
    ["/accounts/get", "replacement-access"],
  ]);
  assert.deepEqual(await h.state(), before);
});

const purchaseCommand = {
  type: "transaction.upsert",
  accountId: "cash",
  categoryId: "dining",
} as const;

function onlyActivity(transactions: Transaction[]) {
  const activity = transactions.filter(({ kind }) => kind !== "adjustment");
  assert.equal(activity.length, 1);
  return activity[0]!;
}

async function pendingImport() {
  const h = await linkedHarness();
  const records = importRecords(
    h.connection.id,
    importFact("pending-edit", true),
  );
  const record = records[0]!;
  await h.setImports({ records });
  const input = {
    connectionId: h.connection.id,
    logicalId: record.id,
    expectedFingerprint: bankImportFingerprint(record),
    expectedRevision: await h.revision(),
    ignore: false,
    command: {
      ...purchaseCommand,
      id: "edit-pending",
      transactionId: "purchase",
      date: "2026-10-19",
      amount: -2375,
      payee: "Neighborhood cafe",
      status: "pending" as const,
    },
  };
  return { ...h, input, record };
}

void test("reviewing imported activity replaces its balance contribution without a reconciliation adjustment or a second charge", async () => {
  const h = await linkedHarness();
  const [record] = importRecords(
    h.connection.id,
    importFact("unreviewed-purchase"),
  );
  await h.setImports({ records: [record!] });
  const before = await h.state();
  assert.equal(
    toShellData({ ...before, view: before.view! }).accounts.find(
      ({ id }) => id === "cash",
    )!.balance,
    8_000,
  );
  assert.equal(before.imports.length, 1);
  await assert.rejects(
    h.api.budget.execute({
      command: {
        type: "account.reconcile",
        id: randomUUID(),
        accountId: "cash",
        date: "2026-10-23",
        balance: 8_000,
        adjustmentId: randomUUID(),
      },
      baseRevision: before.revision,
      clientId: "balance-test",
    }),
    /Review imported bank activity before reconciling/,
  );
  await h.api.budget.resolveImport({
    connectionId: h.connection.id,
    logicalId: record!.id,
    expectedFingerprint: bankImportFingerprint(record!),
    expectedRevision: before.revision,
    command: {
      type: "transaction.upsert",
      id: randomUUID(),
      transactionId: "reviewed-purchase",
      accountId: "cash",
      date: "2026-10-20",
      amount: -2_000,
      payee: "Coffee shop",
      categoryId: "dining",
      status: "posted",
    },
  });
  const after = await h.state();
  assert.equal(after.imports.length, 0);
  assert.equal(
    after.view!.budget.transactions.filter(
      ({ id }) => id === "reviewed-purchase",
    ).length,
    1,
  );
  assert.equal(
    toShellData({ ...after, view: after.view! }).accounts.find(
      ({ id }) => id === "cash",
    )!.balance,
    8_000,
  );
  assert.equal(
    toShellData({
      ...after,
      view: after.view!,
      imports: before.imports,
    }).accounts.find(({ id }) => id === "cash")!.balance,
    8_000,
  );
});

async function postPendingImport(h: Awaited<ReturnType<typeof pendingImport>>) {
  const record = {
    ...h.record,
    current: { ...h.record.current, pending: false },
  };
  await h.setImports({ records: [record] });
  return {
    ...h.input,
    expectedRevision: await h.revision(),
    expectedFingerprint: bankImportFingerprint(record),
  };
}

void test("approving posted bank activity records it reviewed and retries without a second charge", async () => {
  const h = await pendingImport();
  const input = { ...(await postPendingImport(h)), review: "approve" as const };
  const first = await h.api.budget.resolveImport(input);
  const retry = await h.api.budget.resolveImport(input);
  const saved = await h.state();
  assert.equal(first.revision, input.expectedRevision + 1);
  assert.equal(retry.revision, first.revision);
  assert.equal(saved.revision, first.revision);
  assert.equal(saved.imports.length, 0);
  const purchase = onlyActivity(saved.view!.budget.transactions);
  assert.equal(purchase.id, "purchase");
  assert.equal(purchase.providerId, "pending-edit");
  assert.equal(purchase.reviewed, true);
  assert.equal(purchase.status, "posted");
});

void test("bank review refuses Approve on pending activity and Enter now on posted activity", async () => {
  const h = await pendingImport();
  await assert.rejects(
    h.api.budget.resolveImport({ ...h.input, review: "approve" }),
    /pending/i,
  );
  const input = await postPendingImport(h);
  await assert.rejects(
    h.api.budget.resolveImport({ ...input, review: "enter" }),
    /posted/i,
  );
  assert.equal(
    (await h.state()).view!.budget.transactions.filter(
      ({ id }) => id === "purchase",
    ).length,
    0,
  );
});

void test("Reject checks the bank fingerprint, changes no budget transactions, and retries once", async () => {
  const h = await pendingImport();
  const input = {
    connectionId: h.input.connectionId,
    logicalId: h.input.logicalId,
    expectedRevision: await h.revision(),
    expectedFingerprint: h.input.expectedFingerprint,
    operationId: randomUUID(),
    ignore: true,
  };
  const before = await h.state();
  await assert.rejects(
    h.api.budget.resolveImport({
      ...input,
      expectedFingerprint: "b".repeat(64),
    }),
    /bank updated/i,
  );
  assert.equal((await h.state()).imports.length, 1);
  await h.api.budget.resolveImport(input);
  await h.api.budget.resolveImport(input);
  const after = await h.state();
  assert.deepEqual(after.imports, []);
  assert.deepEqual(after.view, before.view);
  assert.equal(after.revision, before.revision + 1);
});

void test("the budget client undoes and redoes a rejected pending import through the budget API", async (t) => {
  const h = await pendingImport();
  const before = await h.state();
  const client = createBudgetClient({
    userId: alice,
    clientBuild: databaseClientBuild,
    transport: h.transport,
  });
  t.after(() => client.dispose());
  await client.ready;
  const operationId = randomUUID();
  const decidedAt = new Date().toISOString();
  client.runChange(
    (rows) => ({
      ...rejectImportChange(
        rows,
        alice,
        h.input.connectionId,
        h.input.logicalId,
        h.input.expectedFingerprint,
        decidedAt,
      ),
      operationId,
    }),
    {
      summary: "Rejected Coffee shop",
      send: (expectedRevision) =>
        h.api.budget.resolveImport({
          connectionId: h.input.connectionId,
          logicalId: h.input.logicalId,
          expectedRevision,
          expectedFingerprint: h.input.expectedFingerprint,
          operationId,
          decidedAt,
          ignore: true,
        }),
    },
  );
  await client.idle();
  assert.deepEqual((await h.state()).imports, []);

  assert.deepEqual(client.store.getSnapshot().undo, {
    actionId: operationId,
    label: "Rejected Coffee shop",
  });
  assert.equal(client.undo()?.ok, true, "Undo restores the rejected import");
  await client.idle();
  const restored = await h.state();
  assert.deepEqual(restored.imports, before.imports);
  assert.deepEqual(restored.view, before.view);

  assert.equal(client.redo()?.ok, true, "Redo rejects the import again");
  await client.idle();
  const redone = await h.state();
  assert.deepEqual(redone.imports, []);
  assert.deepEqual(redone.view, before.view);
});

void test("bulk Enter now supports immediate Undo and Redo while database saves are delayed", async (t) => {
  const h = await linkedHarness();
  const records = importRecords(
    h.connection.id,
    importFact("pending-coffee", true),
    {
      ...importFact("pending-lunch", true),
      name: "Lunch",
      amountCents: 3500,
    },
  );
  await h.setImports({ records });
  const before = await h.state();
  const { transport } = h;
  const client = createBudgetClient({
    userId: alice,
    clientBuild: databaseClientBuild,
    transport,
  });
  t.after(() => client.dispose());
  await client.ready;
  const balance = () =>
    client.store.month("2026-10")!.accounts.find(({ id }) => id === "cash")!
      .balance;
  let release!: () => void;
  const saves = new Promise<void>((resolve) => {
    release = resolve;
  });
  const transactionIds: string[] = [];
  try {
    for (const item of before.imports) {
      const command = {
        type: "transaction.upsert" as const,
        id: randomUUID(),
        transactionId: randomUUID(),
        accountId: "cash",
        date: item.date,
        payee: item.payee,
        amount: item.amount,
        status: "pending" as const,
        reviewed: true,
      };
      transactionIds.push(command.transactionId);
      assert.equal(
        client.run(command, {
          summary: "Entered 2 transactions",
          action: "enter-selection",
          send: async (expectedRevision) => {
            await saves;
            return h.api.budget.resolveImport({
              connectionId: item.connectionId,
              logicalId: item.logicalId,
              expectedFingerprint: item.fingerprint,
              expectedRevision,
              review: "enter",
              command,
            });
          },
        }).ok,
        true,
      );
    }
    await Promise.resolve();
    assert.equal(balance(), 4500);
    assert.equal(client.undo()?.ok, true);
    await Promise.resolve();
    assert.equal(balance(), 10000, "Undo restores the whole unsaved selection");
    assert.equal(client.redo()?.ok, true);
    await Promise.resolve();
    assert.equal(balance(), 4500, "Redo reapplies the whole unsaved selection");
    const waiting = await h.state();
    assert.equal(waiting.imports.length, 2);
    assert.equal(
      waiting.view!.budget.transactions.filter(({ id }) =>
        transactionIds.includes(id),
      ).length,
      0,
    );
  } finally {
    release();
    await client.idle();
  }
  const entered = await h.state();
  assert.deepEqual(entered.imports, []);
  assert.deepEqual(
    entered
      .view!.budget.transactions.filter(({ id }) => transactionIds.includes(id))
      .map((item) => ({
        providerId: item.providerId,
        status: item.status,
        reviewed: item.reviewed,
      })),
    [
      { providerId: "pending-coffee", status: "pending", reviewed: true },
      { providerId: "pending-lunch", status: "pending", reviewed: true },
    ],
  );
  assert.equal(
    entered.view!.accounts.find(({ id }) => id === "cash")!.balance,
    4500,
  );
  assert.equal(client.undo()?.ok, true);
  await client.idle();
  const restored = await h.state();
  assert.deepEqual(restored.imports, before.imports);
  assert.deepEqual(restored.view, before.view);
  const reloaded = createBudgetClient({
    userId: alice,
    clientBuild: databaseClientBuild,
    transport,
  });
  t.after(() => reloaded.dispose());
  await reloaded.ready;
  assert.deepEqual(reloaded.store.month("2026-10"), before.view);
});

void test("a card credit entered while pending matches its posted bank record and changes the balance once", async () => {
  const h = await linkedHarness();
  await h.setBook(
    execute(await h.book(), alice, {
      type: "account.add",
      id: "card",
      accountId: "card",
      name: "Card",
      kind: "credit",
      date: "2026-10-01",
      openingBalance: -5000,
    }),
  );
  await h.setMappings({
    "provider-checking": { accountId: "card", startDate: "2026-10-01" },
  });
  const [record] = importRecords(h.connection.id, {
    ...importFact("pending-credit", true),
    amountCents: -2000,
  });
  await h.setImports({ records: [record!] });
  await h.api.budget.resolveImport({
    connectionId: h.connection.id,
    logicalId: record!.id,
    expectedRevision: await h.revision(),
    expectedFingerprint: bankImportFingerprint(record!),
    review: "enter",
    command: {
      type: "transaction.upsert",
      id: "enter-credit",
      transactionId: "credit",
      accountId: "card",
      date: "2026-10-20",
      amount: 2000,
      payee: "Coffee shop",
      status: "pending",
      reviewed: true,
    },
  });
  const entered = await h.state();
  assert.equal(
    entered.view!.budget.transactions.find(({ id }) => id === "credit")!.status,
    "pending",
  );
  assert.equal(
    entered.view!.accounts.find((item) => item.id === "card")!.balance,
    -5000,
  );
  syncPages([
    {
      added: [
        plaidTransaction({
          transaction_id: "posted-credit",
          pending_transaction_id: "pending-credit",
          amount: -20,
          date: "2026-10-20",
          name: "Coffee shop",
        }),
      ],
      removed: [
        { transaction_id: "pending-credit", account_id: "provider-checking" },
      ],
      next_cursor: "posted-credit",
    },
  ]);
  await syncBanks(h.db, alice);
  const posted = await h.state();
  assert.equal(posted.imports.length, 0);
  const credit = onlyActivity(posted.view!.budget.transactions);
  assert.equal(credit.id, "credit");
  assert.equal(credit.providerId, "posted-credit");
  assert.equal(credit.status, "posted");
  assert.equal(credit.reviewed, true);
  assert.equal(
    posted.view!.accounts.find((item) => item.id === "card")!.balance,
    -3000,
  );
});

void test("the register can edit pending bank activity without clearing it or changing the bank fact", async () => {
  const h = await pendingImport();
  await resolveImport(h.db, alice, h.input);
  const saved = onlyActivity((await h.state()).view!.budget.transactions);
  assert.equal(saved.id, "purchase");
  assert.equal(saved.payee, "Neighborhood cafe");
  assert.equal(saved.amount, -2375);
  assert.equal(saved.date, "2026-10-19");
  assert.equal(saved.categoryId, "dining");
  assert.equal(saved.status, "pending");
  assert.equal(saved.providerId, "pending-edit");
  const stored = (
    await loadRows(db, (await readHouseholdRevision(db, alice))!.workspaceId)
  ).find(
    (row) => row.table === "bankImport" && row.data?.logicalId === h.record.id,
  );
  assert.ok(stored?.table === "bankImport");
  const record = stored.data?.record;
  assert.ok(record && typeof record === "object" && "current" in record);
  assert.deepEqual(record.current, h.record.current);
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("retrying a pending import save does not record it twice", async () => {
  const h = await pendingImport();
  const start = await h.revision();
  await resolveImport(h.db, alice, h.input);
  await resolveImport(h.db, alice, h.input);
  const saved = await h.state();
  const purchase = onlyActivity(saved.view!.budget.transactions);
  assert.equal(purchase.id, "purchase");
  assert.equal(purchase.providerId, "pending-edit");
  assert.equal(purchase.status, "pending");
  assert.equal(saved.revision, start + 1);
  await assert.rejects(
    resolveImport(h.db, alice, {
      ...h.input,
      command: { ...h.input.command, payee: "Different edit" },
    }),
    /different details/,
  );
});

void test("entering a pending import counts it once, removes its review dot, and matches its posted version", async () => {
  const h = await pendingImport();
  const before = await h.state();
  const beforeShell = toShellData({ ...before, view: before.view! });
  assert.equal(
    beforeShell.accounts.find(({ id }) => id === "cash")!.balance,
    10_000,
  );
  await h.api.budget.resolveImport({
    ...h.input,
    command: {
      ...h.input.command,
      date: "2026-10-20",
      amount: -2_000,
      payee: "Coffee shop",
    },
  });
  const entered = await h.state();
  const enteredShell = toShellData({ ...entered, view: entered.view! });
  assert.equal(
    enteredShell.accounts.find(({ id }) => id === "cash")!.balance,
    8_000,
  );
  assert.equal(
    enteredShell.accounts.find(({ id }) => id === "cash")!.toReview,
    false,
  );
  assert.equal(entered.imports.length, 0);
  syncPages([
    {
      added: [
        plaidTransaction({
          transaction_id: "posted-edit",
          pending_transaction_id: "pending-edit",
          name: "Coffee shop",
          date: "2026-10-20",
          amount: 20,
        }),
      ],
      removed: [
        { transaction_id: "pending-edit", account_id: "provider-checking" },
      ],
      next_cursor: "posted",
    },
  ]);
  await syncBanks(h.db, alice);
  const posted = await h.state();
  const postedShell = toShellData({ ...posted, view: posted.view! });
  assert.equal(
    postedShell.accounts.find(({ id }) => id === "cash")!.balance,
    8_000,
  );
  assert.equal(
    postedShell.accounts.find(({ id }) => id === "cash")!.toReview,
    false,
  );
  const purchase = onlyActivity(posted.view!.budget.transactions);
  assert.equal(purchase.id, "purchase");
  assert.equal(purchase.providerId, "posted-edit");
  assert.equal(purchase.status, "posted");
});

void test("an edited pending import posts to the same transaction and keeps the user's payee and category", async () => {
  const h = await pendingImport();
  await resolveImport(h.db, alice, h.input);
  mockPlaid(async (url: string | URL | Request) => {
    if (requestUrl(url).pathname === "/transactions/sync")
      return Response.json({
        added: [
          plaidTransaction({
            transaction_id: "posted-edit",
            pending_transaction_id: "pending-edit",
            amount: 24,
            name: "Coffee shop final",
          }),
        ],
        modified: [],
        removed: [
          { transaction_id: "pending-edit", account_id: "provider-checking" },
        ],
        accounts: accountsResponse().accounts,
        next_cursor: "posted",
        has_more: false,
      });
    return Response.json(accountsResponse());
  });
  await syncBanks(h.db, alice);
  const purchase = onlyActivity((await h.state()).view!.budget.transactions);
  assert.equal(purchase.id, "purchase");
  assert.equal(purchase.providerId, "posted-edit");
  assert.equal(purchase.status, "posted");
  assert.equal(purchase.amount, -2400);
  assert.equal(purchase.payee, "Neighborhood cafe");
  assert.equal(purchase.categoryId, "dining");
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("entering a pending bank transfer approves both sides without marking them posted", async () => {
  const h = await pendingImport();
  await h.setBook(
    execute(await h.book(), alice, {
      type: "account.add",
      id: "savings",
      accountId: "savings",
      name: "Savings",
      kind: "cash",
      openingBalance: 0,
    }),
  );
  await resolveImport(h.db, alice, {
    ...h.input,
    expectedRevision: await h.revision(),
    command: {
      ...h.input.command,
      type: "transaction.upsert",
      transferAccountId: "savings",
      categoryId: undefined,
    },
  });
  const transactions = (await h.state()).view!.budget.transactions;
  const purchase = transactions.find(({ id }) => id === "purchase")!;
  const pair = transactions.filter(
    ({ linkedId }) => linkedId === purchase.linkedId,
  );
  assert.deepEqual(
    pair.map(({ accountId, amount }) => [accountId, amount]).sort(),
    [
      ["cash", -2375],
      ["savings", 2375],
    ],
  );
  assert.equal(
    pair.every((item) => item.status === "pending" && item.reviewed),
    true,
  );
});

void test("a pending import edit refuses stale bank facts, stale budgets, and other users", async () => {
  const h = await pendingImport();
  const start = await h.revision();
  await assert.rejects(
    resolveImport(h.db, alice, {
      ...h.input,
      expectedFingerprint: "a".repeat(64),
    }),
    /bank updated/,
  );
  await assert.rejects(
    resolveImport(h.db, alice, {
      ...h.input,
      expectedRevision: 99,
    }),
    /budget changed/,
  );
  await assert.rejects(resolveImport(h.db, bob, h.input), {
    code: "NOT_FOUND",
  });
  assert.deepEqual(
    (await h.state()).view!.budget.transactions.filter(
      ({ id }) => id === "purchase",
    ),
    [],
  );
  assert.equal(await h.revision(), start);
});

void test("pending edits retain bank status and reject account changes or duplicate ledger records", async () => {
  const h = await pendingImport();
  await assert.rejects(
    resolveImport(h.db, alice, {
      ...h.input,
      command: { ...h.input.command, accountId: "another-account" },
    }),
    /must match the bank fact/,
  );
  await h.setBook(
    execute(await h.book(), alice, {
      ...h.input.command,
      id: "existing",
      transactionId: "existing",
      amount: -2000,
      date: "2026-10-20",
      payee: "Coffee shop",
    }),
  );
  await assert.rejects(
    resolveImport(h.db, alice, {
      ...h.input,
      expectedRevision: await h.revision(),
    }),
    /matching ledger record/,
  );
  assert.deepEqual(
    (await h.state())
      .view!.budget.transactions.filter(({ id }) =>
        ["existing", "purchase"].includes(id),
      )
      .map((item) => item.id),
    ["existing"],
  );
  const fresh = await pendingImport();
  await resolveImport(fresh.db, alice, {
    ...fresh.input,
    command: { ...fresh.input.command, status: "posted" },
  });
  assert.equal(
    (await fresh.state()).view!.budget.transactions.find(
      ({ id }) => id === "purchase",
    )!.status,
    "pending",
  );
});

void test("entering two identical pending bank transactions records both, since each has its own bank identity", async () => {
  const h = await linkedHarness();
  const records = importRecords(
    h.connection.id,
    importFact("first-transfer", true),
    importFact("second-transfer", true),
  );
  await h.setImports({ records });
  for (const [index, record] of records.entries())
    await resolveImport(h.db, alice, {
      connectionId: h.connection.id,
      logicalId: record.id,
      expectedFingerprint: bankImportFingerprint(record),
      expectedRevision: await h.revision(),
      ignore: false,
      review: "enter",
      command: {
        type: "transaction.upsert",
        id: `enter-${index}`,
        transactionId: `transfer-${index}`,
        accountId: "cash",
        date: "2026-10-20",
        amount: -2000,
        payee: "Coffee shop",
        categoryId: "dining",
        status: "pending",
      },
    });
  assert.deepEqual(
    (await h.state())
      .view!.budget.transactions.filter(({ providerId }) => providerId)
      .map(({ id, amount, providerId }) => [id, amount, providerId])
      .sort(),
    [
      ["transfer-0", -2000, "first-transfer"],
      ["transfer-1", -2000, "second-transfer"],
    ],
  );
});

void test("a hand-entered record already linked to one bank transaction does not block entering its identical twin", async () => {
  const h = await linkedHarness();
  const records = importRecords(
    h.connection.id,
    importFact("linked-purchase"),
    importFact("twin-purchase"),
  );
  const [first, second] = records;
  await h.setImports({ records });
  const purchase = {
    ...purchaseCommand,
    amount: -2000,
    date: "2026-10-20",
    payee: "Coffee shop",
    status: "posted" as const,
  };
  await h.setBook(
    execute(await h.book(), alice, {
      ...purchase,
      id: "by-hand",
      transactionId: "by-hand",
    }),
  );
  await resolveImport(h.db, alice, {
    connectionId: h.connection.id,
    logicalId: first!.id,
    expectedRevision: await h.revision(),
    ignore: false,
    existingTransactionId: "by-hand",
  });
  await resolveImport(h.db, alice, {
    connectionId: h.connection.id,
    logicalId: second!.id,
    expectedFingerprint: bankImportFingerprint(second!),
    expectedRevision: await h.revision(),
    ignore: false,
    command: {
      ...purchase,
      id: "enter-twin",
      transactionId: "twin",
    },
  });
  assert.deepEqual(
    (await h.state())
      .view!.budget.transactions.filter(({ amount }) => amount === -2000)
      .map(({ id, providerId }) => [id, providerId ?? null])
      .sort(),
    [
      ["by-hand", null],
      ["twin", "twin-purchase"],
    ],
  );
});

void test("first-connect inbox excludes unrecorded tombstones while preserving opening-balance discrepancies", async () => {
  const h = await harness();
  const initial = applyTransactionSync(
    [],
    {
      added: [
        { ...importFact("already-removed"), name: "Old bookstore record" },
        { ...importFact("opening-posted"), name: "Opening coffee purchase" },
        { ...importFact("dropped-pending", true), name: "Pending bus fare" },
      ],
      modified: [],
      removed: [
        {
          providerTransactionId: "already-removed",
          providerAccountId: "provider-checking",
        },
      ],
    },
    h.connection.id,
  ).records;
  await h.setMappings({
    "provider-checking": {
      accountId: "cash",
      startDate: "2026-10-20",
      openingSnapshot: openingSnapshot(initial, "provider-checking"),
    },
  });
  const updated = applyTransactionSync(
    initial,
    {
      added: [],
      modified: [],
      removed: ["opening-posted", "dropped-pending"].map(
        (providerTransactionId) => ({
          providerTransactionId,
          providerAccountId: "provider-checking",
        }),
      ),
    },
    h.connection.id,
  );
  await h.setImports({ records: updated.records });
  const inbox = await bankInbox(h.db, alice);
  assert.equal(inbox.length, 1);
  assert.equal(
    inbox[0]!.logicalId,
    initial.find(
      (record) => record.current.providerTransactionId === "opening-posted",
    )!.id,
  );
  assert.equal(inbox[0]!.eligibility, "opening_snapshot_changed");
  assert.equal(
    (
      await loadRows(db, (await readHouseholdRevision(db, alice))!.workspaceId)
    ).filter((row) => row.table === "bankImport" && row.data?.record).length,
    3,
    "technical history remains inspectable",
  );
});

void test("first-connect opening history ignores payee-only changes for saved legacy snapshots", async () => {
  const h = await harness();
  const original = {
    provider: "plaid" as const,
    providerTransactionId: "opening",
    providerAccountId: "provider-checking",
    pendingTransactionId: null,
    amountCents: 2000,
    currency: "USD" as const,
    date: "2026-10-20",
    authorizedDate: null,
    name: "Coffee shop",
    merchantName: null,
    pending: false,
  };
  const initial = importRecords(h.connection.id, original);
  const id = initial[0]!.id;
  const legacySnapshot = {
    postedImportIds: [id],
    fingerprints: {
      [id]: "0490a2aa31d5b080a5d4b8a0d9d72ca3df20f0fe029339ff82849db13a408693",
    },
  };
  await h.setMappings({
    "provider-checking": {
      accountId: "cash",
      startDate: "2026-10-20",
      openingSnapshot: legacySnapshot,
    },
  });
  const updated = applyTransactionSync(
    initial,
    {
      added: [],
      modified: [
        {
          ...initial[0]!.current,
          name: "COFFEE SHOP #123",
          merchantName: "Coffee shop",
        },
      ],
      removed: [],
    },
    h.connection.id,
  ).records;
  await h.setImports({ records: updated });
  assert.deepEqual(await bankInbox(h.db, alice), []);
  updated[0]!.current.amountCents += 100;
  await h.setImports({ records: updated });
  assert.equal(
    (await bankInbox(h.db, alice))[0]!.eligibility,
    "opening_snapshot_changed",
  );
});

async function pendingCoffeePurchase() {
  const h = await harness();
  let book = execute(await h.book(), alice, {
    type: "account.add",
    id: "cash",
    accountId: "cash",
    name: "Cash",
    kind: "cash",
    openingBalance: 10000,
    date: "2026-10-19",
  });
  book = execute(book, alice, {
    type: "category.add",
    id: "category",
    categoryId: "dining",
    name: "Dining out",
  });
  book = execute(book, alice, {
    type: "transaction.upsert",
    id: "purchase",
    transactionId: "purchase",
    accountId: "cash",
    date: "2026-10-20",
    amount: -2000,
    payee: "Coffee shop",
    status: "pending",
    categoryId: "dining",
  });
  await h.setBook(book);
  const initial = importRecords(h.connection.id, importFact("pending", true));
  await h.setMappings({
    "provider-checking": { accountId: "cash", startDate: "2026-10-20" },
  });
  return { h, initial };
}

void test("inbox categories come from the linked ledger category, and normal posting has no discrepancy", async () => {
  const { h, initial } = await pendingCoffeePurchase();
  const posted = applyTransactionSync(
    initial,
    {
      added: [{ ...importFact("posted"), pendingTransactionId: "pending" }],
      modified: [],
      removed: [
        {
          providerTransactionId: "pending",
          providerAccountId: "provider-checking",
        },
      ],
    },
    h.connection.id,
  ).records;
  posted[0]!.categoryId = "outdated-import-category";
  await h.setImports({
    records: posted,
    resolved: {
      [posted[0]!.id]: {
        fingerprint: "b".repeat(64),
        transactionId: "purchase",
      },
    },
  });
  const inbox = await bankInbox(h.db, alice);
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0]!.removed, false);
  assert.equal(inbox[0]!.needsMatchReview, false);
  assert.equal(inbox[0]!.error, null);
  assert.equal(inbox[0]!.categoryName, "Dining out");
  await assert.rejects(
    resolveImport(h.db, alice, {
      connectionId: h.connection.id,
      logicalId: posted[0]!.id,
      expectedRevision: await h.revision(),
      ignore: false,
      command: {
        type: "transaction.upsert",
        id: "duplicate",
        transactionId: "duplicate",
        accountId: "cash",
        date: "2026-10-20",
        amount: -2000,
        payee: "Coffee shop",
      },
    }),
    /already linked to a budget transaction/,
  );
});

for (const delivery of [
  "same sync",
  "separate syncs",
  "user deletion",
] as const)
  void test(`explicit pending posting (${delivery}) preserves one categorized purchase and respects user deletion`, async () => {
    const { h, initial } = await pendingCoffeePurchase();
    if (delivery === "user deletion")
      await h.setBook(
        execute(await h.book(), alice, {
          type: "transaction.remove",
          id: "user-delete-purchase",
          transactionId: "purchase",
        }),
      );
    await h.setImports({
      records: initial,
      resolved: {
        [initial[0]!.id]: {
          fingerprint: "b".repeat(64),
          transactionId: "purchase",
        },
      },
    });
    let syncCount = 0;
    mockPlaid(async (url: string | URL | Request) => {
      if (requestUrl(url).pathname === "/transactions/sync") {
        syncCount++;
        const removalOnly = delivery !== "same sync" && syncCount === 1;
        return Response.json({
          added: removalOnly
            ? []
            : [
                plaidTransaction({
                  transaction_id: "posted",
                  pending_transaction_id: "pending",
                  amount: 20,
                }),
              ],
          modified: [],
          removed: [
            { transaction_id: "pending", account_id: "provider-checking" },
          ],
          accounts: accountsResponse().accounts,
          next_cursor: removalOnly ? "pending-removed" : "posted",
          has_more: false,
          transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
        });
      }
      return Response.json(accountsResponse());
    });
    if (delivery !== "same sync") {
      assert.deepEqual(await h.sync(), {
        imported: 0,
        updated: delivery === "user deletion" ? 0 : 1,
      });
      assert.equal(
        (await h.state()).view!.budget.transactions.find(
          ({ id }) => id === "purchase",
        )!.removed,
        true,
      );
      if (delivery !== "user deletion")
        assert.deepEqual(await bankInbox(h.db, alice), []);
    }
    assert.deepEqual(await h.sync(), {
      imported: 0,
      updated: delivery === "user deletion" ? 0 : 1,
    });
    const purchase = onlyActivity((await h.state()).view!.budget.transactions);
    assert.equal(purchase.id, "purchase");
    assert.equal(
      purchase.providerId,
      delivery === "user deletion" ? undefined : "posted",
    );
    assert.equal(
      purchase.status,
      delivery === "user deletion" ? "pending" : "posted",
    );
    assert.equal(purchase.amount, -2000);
    assert.equal(purchase.categoryId, "dining");
    assert.equal(purchase.reviewed, true);
    assert.equal(Boolean(purchase.removed), delivery === "user deletion");
    if (delivery !== "user deletion")
      assert.deepEqual(await bankInbox(h.db, alice), []);
    assert.deepEqual(await h.sync(), {
      imported: 0,
      updated: 0,
    });
  });

function requestGate(expected = 1) {
  let arrived = 0;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  test.after(release);
  return {
    async pause() {
      if (++arrived === expected) started();
      await released;
    },
    async whilePending<T>(
      operation: Promise<unknown>,
      concurrent?: () => Promise<T>,
    ) {
      try {
        const pending = await Promise.race([
          ready.then(() => true),
          operation.then(() => false),
        ]);
        assert.ok(pending, "Bank operation finished before reaching Plaid");
        return await concurrent?.();
      } finally {
        release();
      }
    },
  };
}

function mockOverlappingBalances() {
  const gate = requestGate();
  let calls = 0;
  mockPlaid(async (url) => {
    if (requestUrl(url).pathname === "/transactions/sync")
      return Response.json({
        added: [],
        modified: [],
        removed: [],
        accounts: accountsResponse().accounts,
        next_cursor: "next",
        has_more: false,
        transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
      });
    assert.equal(requestUrl(url).pathname, "/accounts/get");
    const first = ++calls === 1;
    if (first) await gate.pause();
    const response = accountsResponse();
    response.accounts[0]!.balances.current = first ? 100 : 200;
    return Response.json(response);
  });
  return gate;
}

void test(
  "an older reconnect response cannot overwrite a newer bank refresh",
  { timeout: 30_000 },
  async () => {
    const h = await linkedHarness();
    const gate = mockOverlappingBalances();
    const earlier = reconnectBank(db, alice, h.connection.id);
    await gate.whilePending(earlier, () =>
      reconnectBank(db, alice, h.connection.id),
    );
    await assert.rejects(earlier, {
      code: "CONFLICT",
      message: /Another bank update finished first/,
    });
    assert.equal((await h.details()).accounts[0]!.currentBalance, 200);
  },
);

void test(
  "an older transaction sync cannot overwrite a completed reconnect",
  { timeout: 30_000 },
  async () => {
    const h = await linkedHarness();
    const gate = mockOverlappingBalances();
    const earlier = syncBanks(db, alice);
    const current = await gate.whilePending(earlier, async () => {
      await reconnectBank(db, alice, h.connection.id);
      return h.details();
    });
    const { outcomes } = await earlier;
    assert.deepEqual(
      outcomes.map(({ connectionId, kind }) => [connectionId, kind]),
      [[h.connection.id, "deferred"]],
    );
    assert.deepEqual(await h.details(), current);
  },
);

void test(
  "concurrent initial Link completions cannot exchange the same bank twice",
  { timeout: 30_000 },
  async () => {
    const h = await harness();
    const gate = requestGate();
    let exchanges = 0;
    mockPlaid(async (url: string | URL | Request) => {
      if (requestUrl(url).pathname === "/item/public_token/exchange") {
        const number = ++exchanges;
        if (number === 1) await gate.pause();
        return Response.json({
          access_token: `concurrent-token-${number}`,
          item_id: `concurrent-${run}-${number}`,
        });
      }
      assert.equal(requestUrl(url).pathname, "/accounts/get");
      return Response.json(accountsResponse());
    });
    const earlier = exchangeBankToken(
      db,
      alice,
      "first-public",
      linkMetadata(),
    );
    await gate.whilePending(earlier, () =>
      assert.rejects(
        exchangeBankToken(db, alice, "second-public", linkMetadata()),
        {
          code: "CONFLICT",
          message: /Another bank connection is being saved/,
        },
      ),
    );
    await earlier;
    assert.equal(
      (await h.state()).connections.filter(
        (c) => c.institutionId === "ins-chase",
      ).length,
      1,
    );
    assert.equal(exchanges, 1);
  },
);

void test("missing identity for a cash account does not block adding a new credit card", async () => {
  const h = await linkedHarness();
  await h.setImports({
    institutionId: "ins-chase",
    institutionName: "Chase",
    accounts: [],
  });
  mockPlaid(async (url: string | URL | Request) => {
    const response = accountsResponse();
    Object.assign(response.accounts[0]!, {
      account_id: "new-credit",
      name: "New credit card",
      type: "credit",
      subtype: "credit card",
    });
    if (requestUrl(url).pathname === "/transactions/sync")
      return Response.json({
        added: [],
        modified: [],
        removed: [],
        accounts: response.accounts,
        next_cursor: "credit",
        has_more: false,
        transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
      });
    return Response.json(response);
  });
  await syncBanks(db, alice);
  const before = (await h.state()).view!.budget.accounts.find(
    (account) => account.id === "cash",
  );
  await h.api.budget.setupBankAccounts({
    connectionId: h.connection.id,
    operationId: randomUUID(),
    expectedRevision: await h.revision(),
    accounts: [
      {
        providerAccountId: "new-credit",
        name: "New credit card",
        expectedBalance: 123.45,
      },
    ],
  });
  const after = (await h.state()).view!.budget.accounts;
  assert.deepEqual(
    after.find((account) => account.id === "cash"),
    before,
  );
  assert.equal(after.filter((account) => account.kind === "credit").length, 1);
});

void test("Add accounts cannot duplicate a mapped checking account whose Plaid ID changed after its cached identity was lost", async () => {
  const h = await linkedHarness();
  await h.setImports({
    institutionId: "ins-chase",
    institutionName: "Chase",
    accounts: [],
  });
  mockPlaid(async (url: string | URL | Request) => {
    const response = accountsResponse();
    response.accounts[0]!.account_id = "provider-checking-reauthorized";
    if (requestUrl(url).pathname === "/transactions/sync")
      return Response.json({
        added: [],
        modified: [],
        removed: [],
        accounts: response.accounts,
        next_cursor: "reauthorized",
        has_more: false,
        transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
      });
    assert.equal(requestUrl(url).pathname, "/accounts/get");
    return Response.json(response);
  });
  await reconnectBank(db, alice, h.connection.id);
  await h.sync();
  const before = await h.state();
  await assert.rejects(
    h.api.budget.setupBankAccounts({
      connectionId: h.connection.id,
      operationId: randomUUID(),
      expectedRevision: before.revision,
      accounts: [
        {
          providerAccountId: "provider-checking-reauthorized",
          name: "Checking",
          expectedBalance: 123.45,
        },
      ],
    }),
    /link this bank account to its existing budget account/i,
  );
  const after = await h.state();
  assert.equal(
    after.view!.budget.accounts.filter((a) => a.kind === "cash").length,
    1,
    "the returned checking account must not create a second budget account",
  );
  assert.deepEqual(after.view, before.view);
  assert.deepEqual(
    after.connections[0]!.accountMappings,
    before.connections[0]!.accountMappings,
  );
});

void test("a mapped account with missing cached identity routes a fresh Link back to the existing bank", async () => {
  const h = await linkedHarness();
  await h.setImports({
    institutionId: "ins-chase",
    institutionName: "Chase",
    accounts: [],
  });
  const before = await h.state();
  const fetcher = mockPlaid(async () => {
    throw new Error("A potential duplicate must not be exchanged");
  });
  await assert.rejects(
    exchangeBankToken(db, alice, "public-duplicate", linkMetadata()),
    /Choose shared accounts/,
  );
  assert.equal(fetcher.mock.callCount(), 0);
  assert.deepEqual(await h.state(), before);
});

void test("a partial reconnect merges fresh details without forgetting other mapped accounts", async () => {
  const h = await linkedHarness();
  await h.setBook(
    execute(await h.book(), alice, {
      type: "account.add",
      id: "savings",
      accountId: "savings",
      name: "Savings",
      kind: "cash",
      openingBalance: 50000,
      date: "2026-10-01",
    }),
  );
  const mappings = {
    "provider-checking": { accountId: "cash", startDate: "2026-10-01" },
    "provider-savings": { accountId: "savings", startDate: "2026-10-01" },
  };
  await h.setMappings(mappings);
  const checking = storedChecking("Chase checking");
  const savings = {
    ...checking,
    accountId: "provider-savings",
    name: "Chase savings",
    mask: "5678",
    subtype: "savings",
    currentBalance: 500,
    availableBalance: 500,
  };
  await h.setImports({
    accounts: [checking, savings],
    institutionId: "ins-chase",
    institutionName: "Chase",
    synchronizedAccountIds: [checking.accountId, savings.accountId],
  });
  const before = await h.state();
  let shareSavings = false;
  mockPlaid(async (url: string | URL | Request) => {
    const response = accountsResponse();
    if (shareSavings)
      response.accounts.push({
        ...response.accounts[0]!,
        account_id: "provider-savings",
        name: "Chase savings",
        mask: "5678",
        subtype: "savings",
        balances: {
          ...response.accounts[0]!.balances,
          current: 510,
          available: 510,
        },
      });
    if (requestUrl(url).pathname === "/transactions/sync")
      return Response.json({
        added: [],
        modified: [],
        removed: [],
        accounts: response.accounts,
        next_cursor: "same",
        has_more: false,
        transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
      });
    assert.equal(requestUrl(url).pathname, "/accounts/get");
    return Response.json(response);
  });
  await reconnectBank(db, alice, h.connection.id);
  let details = await h.details();
  assert.deepEqual(
    details.accounts.map((a) => [a.accountId, a.currentBalance]),
    [
      ["provider-checking", 123.45],
      ["provider-savings", 500],
    ],
  );
  assert.deepEqual(details.accountMappings, mappings);
  assert.deepEqual(details.unavailableAccountIds, ["provider-savings"]);
  await syncBanks(db, alice);
  details = await h.details();
  assert.deepEqual(
    details.accounts.find((a) => a.accountId === "provider-savings"),
    savings,
  );
  assert.deepEqual(details.synchronizedAccountIds, ["provider-checking"]);
  assert.deepEqual(details.unavailableAccountIds, ["provider-savings"]);
  assert.deepEqual((await h.state()).view, before.view);
  shareSavings = true;
  await reconnectBank(db, alice, h.connection.id);
  details = await h.details();
  assert.deepEqual(details.unavailableAccountIds ?? [], []);
  assert.equal(
    details.accounts.find((a) => a.accountId === "provider-savings")!
      .currentBalance,
    510,
  );
  assert.deepEqual(details.accountMappings, mappings);
  assert.deepEqual((await h.state()).view, before.view);
});

// A connection whose one mapped checking account Plaid reports with the
// persistent id its institution assigns, and recorded history on it.
async function persistentHarness(persistentAccountId?: string) {
  const h = await linkedHarness();
  await recordPurchase(h);
  await h.setImports({
    accounts: [
      {
        accountId: "provider-checking",
        ...(persistentAccountId ? { persistentAccountId } : {}),
        name: "Chase checking",
        officialName: null,
        mask: "1234",
        type: "depository",
        subtype: "checking",
        currentBalance: 95,
        availableBalance: 95,
        currency: "USD",
      },
    ],
    institutionId: "ins-chase",
    institutionName: "Chase",
    transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
    synchronizedAccountIds: ["provider-checking"],
  });
  const today = "2026-10-31";
  let later = false;
  const response = () => ({
    ...accountsResponse(),
    accounts: [
      {
        ...accountsResponse().accounts[0]!,
        account_id: "provider-checking-reissued",
        ...(persistentAccountId
          ? { persistent_account_id: persistentAccountId }
          : {}),
        balances: {
          ...accountsResponse().accounts[0]!.balances,
          current: later ? 91 : 93,
          available: later ? 91 : 93,
        },
      },
    ],
  });
  mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    switch (requestUrl(url).pathname) {
      case "/item/get":
        return Response.json({ item: { error: null } });
      case "/accounts/get":
        return Response.json(response());
      case "/transactions/sync":
        return Response.json({
          added: later
            ? [
                plaidTransaction({
                  transaction_id: "new-purchase",
                  account_id: "provider-checking-reissued",
                  amount: 2,
                  date: today,
                  name: "New purchase",
                }),
              ]
            : [],
          modified: [],
          removed: [],
          accounts: response().accounts,
          has_more: false,
          next_cursor: later ? "later" : "reissued",
          transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
        });
      default:
        throw new Error("Unexpected provider request");
    }
  });
  const state = await h.state();
  return {
    ...h,
    before: state.view!.budget,
    newActivity: () => {
      later = true;
    },
  };
}

async function recordedDecisions(type: string) {
  const workspaceId = (await readHouseholdRevision(db, alice))!.workspaceId;
  const operations = (await recentOperations(db, workspaceId, 100)).filter(
    (operation) => operation.type === type,
  );
  return Promise.all(
    operations.map(
      async ({ operationId }) =>
        (await findOperation(db, workspaceId, operationId))!.command,
    ),
  );
}

void test("reconnect records rung 1 when the same provider account retains its live link", async () => {
  const h = await linkedHarness();
  mock.method(globalThis, "fetch", async () =>
    Response.json(accountsResponse()),
  );
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  const before = (await h.state()).view!.budget;
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  const decisions = await recordedDecisions("bank.accounts.identify");
  assert.equal(decisions.length, 2);
  for (const decision of decisions)
    assert.deepEqual(decision, {
      connectionId: h.connection.id,
      decisions: [
        {
          rung: 1,
          from: "provider-checking",
          to: "provider-checking",
          accountId: "cash",
        },
      ],
    });
  assert.deepEqual((await h.state()).view!.budget, before);
});

void test("a re-shared account with a new Plaid id and the same persistent id keeps its budget account without a question", async (t) => {
  pinSetupDay(t);
  const h = await persistentHarness("persistent-checking");
  const followed = {
    "provider-checking-reissued": {
      accountId: "cash",
      startDate: "2026-10-01",
    },
  };
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  let details = await h.details();
  assert.deepEqual(details.accountMappings, followed);
  assert.deepEqual(
    details.accounts.map((a) => [a.accountId, a.currentBalance]),
    [["provider-checking-reissued", 93]],
    "the retired id leaves the catalog and the account shows a fresh balance",
  );
  assert.deepEqual(details.unavailableAccountIds ?? [], []);
  await h.api.budget.sync();
  const state = await h.state();
  details = state.connections[0]!;
  assert.deepEqual(details.accountMappings, followed);
  assert.deepEqual(
    details.accounts.map((a) => [a.accountId, a.currentBalance]),
    [["provider-checking-reissued", 93]],
  );
  const after = state.view!.budget;
  assert.deepEqual(after.accounts, h.before.accounts);
  assert.deepEqual(after.transactions, h.before.transactions);
  assert.deepEqual(await bankInbox(db, alice), []);
  await assert.rejects(
    h.api.budget.setupBankAccounts({
      connectionId: h.connection.id,
      operationId: randomUUID(),
      expectedRevision: await h.revision(),
      accounts: [
        {
          providerAccountId: "provider-checking-reissued",
          name: "Checking",
          expectedBalance: 93,
        },
      ],
    }),
    /already added/i,
    "the re-shared account is not addable as a second budget account",
  );
  assert.deepEqual(
    await recordedDecisions("bank.accounts.supersede"),
    [
      {
        connectionId: h.connection.id,
        decisions: [
          {
            rung: 2,
            from: "provider-checking",
            to: "provider-checking-reissued",
            accountId: "cash",
          },
        ],
      },
    ],
    "the automatic decision is recorded with the rung that fired",
  );
  h.newActivity();
  await h.api.budget.sync();
  const inbox = await bankInbox(db, alice);
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0]!.accountId, "cash");
  assert.equal(inbox[0]!.amount, -200);
});

void test("a new Plaid id without a persistent id still needs the user to confirm recovery", async (t) => {
  pinSetupDay(t);
  const h = await persistentHarness();
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  await h.api.budget.sync();
  const details = await h.details();
  assert.deepEqual(details.accountMappings, {
    "provider-checking": { accountId: "cash", startDate: "2026-10-01" },
  });
  assert.deepEqual(details.unavailableAccountIds, ["provider-checking"]);
  assert.deepEqual(details.accounts.map((a) => a.accountId).sort(), [
    "provider-checking",
    "provider-checking-reissued",
  ]);
  const selected = {
    providerAccountId: "provider-checking-reissued",
    name: "Checking",
    expectedBalance: 93,
  };
  await assertRecoveryRequiresReconciliation(h, h.connection.id, selected);
  const after = (await h.state()).view!.budget;
  assert.deepEqual(after.accounts, h.before.accounts);
  assert.deepEqual(after.transactions, h.before.transactions);
  assert.deepEqual(
    await recordedDecisions("bank.accounts.supersede"),
    [],
    "no automatic identity decision is made without a persistent id",
  );
});

void test("update mode reuses the private Item token, registers the webhook, and a completed reconnect returns the connection to connected", async () => {
  const h = await harness();
  process.env.APP_BASE_URL = "https://caishen.example";
  await h.db.bankConnection.update({
    where: { id: h.connection.id },
    data: { status: "login_required", newAccountsAvailable: true },
  });
  await h.setMappings({
    "provider-checking": { accountId: "cash", startDate: "2026-10-01" },
  });
  const records = importRecords(h.connection.id, importFact("earlier"));
  const earlier = records[0]!.id;
  const savedHistory = {
    records,
    errors: { [earlier]: "Review an earlier import" },
    reviews: { [earlier]: [{ message: "Original review evidence" }] },
    synchronizedAccountIds: ["provider-checking"],
    transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
  };
  await h.setImports(savedHistory);
  const priorInbox = await bankInbox(h.db, alice);
  assert.equal(priorInbox.length, 1);
  assert.equal(priorInbox[0]!.error, "Review an earlier import");
  const fetcher = mockPlaid(
    async (url: string | URL | Request, init?: RequestInit) => {
      const path = requestUrl(url).pathname;
      const request = JSON.parse(init?.body as string) as Record<
        string,
        unknown
      >;
      if (path === "/item/webhook/update") {
        assert.equal(
          request.webhook,
          "https://caishen.example/api/webhooks/plaid",
        );
        return Response.json({ item: {}, request_id: "webhook-registration" });
      }
      if (path === "/link/token/create") {
        assert.equal(request.products, undefined);
        assert.deepEqual(request.update, { account_selection_enabled: true });
        assert.equal(request.redirect_uri, process.env.PLAID_REDIRECT_URI);
        assert.equal(request.webhook, undefined);
        return Response.json({
          link_token: "link-update",
          expiration: "2026-10-20T12:00:00Z",
        });
      }
      assert.equal(path, "/accounts/get");
      return Response.json(accountsResponse());
    },
  );
  const link = await linkBankToken(h.db, alice, h.connection.id);
  assert.deepEqual(link, {
    linkToken: "link-update",
    expiration: "2026-10-20T12:00:00Z",
    redirectUri: "https://caishen.example/plaid/oauth",
  });
  const result = await reconnectBank(h.db, alice, h.connection.id);
  assert.deepEqual(result, { id: h.connection.id });
  assert.deepEqual(plaidRequests(fetcher), [
    ["/item/webhook/update", "private-access-token"],
    ["/link/token/create", "private-access-token"],
    ["/accounts/get", "private-access-token"],
  ]);
  const registration = await db.bankProviderEvent.findFirstOrThrow({
    where: {
      clerkUserId: alice,
      connectionId: h.connection.id,
      method: "/item/webhook/update",
    },
  });
  assert.equal(registration.requestId, "webhook-registration");
  assert.equal(registration.errorCode, null);
  assert.ok(!JSON.stringify(registration).includes("private-access-token"));
  const state = await h.state();
  const details = state.connections[0]!;
  assert.equal(details.error, null);
  assert.equal(details.status, "connected");
  assert.equal(details.newAccountsAvailable, false);
  assert.deepEqual(await bankInbox(h.db, alice), priorInbox);
  assert.deepEqual(
    details.accounts.map((a) => [a.name, a.currentBalance]),
    [["Chase checking", 123.45]],
  );
  assert.deepEqual(
    state.view!.budget.accounts.filter((account) => !isCounterparty(account)),
    [],
  );
  assert.deepEqual(details.synchronizedAccountIds, []);
  assert.equal(details.transactionStatus, null);
  mock.restoreAll();
  const failedFetch = mockPlaid(async () => {
    return Response.json(
      {
        error_code: "INVALID_FIELD",
        request_id: "webhook-registration-failed",
      },
      { status: 400 },
    );
  });
  await assert.rejects(
    linkBankToken(h.db, alice, h.connection.id),
    /INVALID_FIELD/,
  );
  assert.deepEqual(plaidRequests(failedFetch), [
    ["/item/webhook/update", "private-access-token"],
  ]);
  const failed = await db.bankProviderEvent.findFirstOrThrow({
    where: { clerkUserId: alice, requestId: "webhook-registration-failed" },
  });
  assert.equal(failed.method, "/item/webhook/update");
  assert.equal(failed.errorCode, "INVALID_FIELD");
});

void test("exchange refuses an Item already owned by another user without replacing its credential", async () => {
  const h = await harness();
  await onboard(db, bob, {
    name: "Bob",
    month: "2026-10",
    timezone: "America/Los_Angeles",
  });
  const before = (await h.saved()).encryptedToken;
  mockPlaid(async () =>
    Response.json({
      access_token: "new-private-token",
      item_id: h.connection.itemId,
    }),
  );
  await assert.rejects(
    exchangeBankToken(h.db, bob, "public-token", linkMetadata()),
    {
      code: "CONFLICT",
    },
  );
  assert.equal((await h.saved()).encryptedToken, before);
});

async function storedGoldCard() {
  const h = await harness();
  await h.setImports({
    institutionId: "ins-amex",
    institutionName: "American Express",
    accounts: [
      {
        accountId: "old-gold",
        name: "American Express Gold Card",
        officialName: null,
        mask: "1234",
        type: "credit",
        subtype: "credit card",
        currentBalance: 435.08,
        availableBalance: null,
        currency: "USD",
      },
    ],
  });
  return h;
}

void test("Link metadata rejects duplicate cards before exchanging a public token", async () => {
  const h = await storedGoldCard();
  const fetcher = mockPlaid(async (url: string | URL | Request) => {
    const path = requestUrl(url).pathname;
    if (path === "/item/public_token/exchange")
      return Response.json({
        access_token: "duplicate-token",
        item_id: `duplicate-${run}`,
      });
    return Response.json({
      item: {
        institution_id: "ins-amex",
        institution_name: "American Express",
      },
      accounts: [
        {
          ...accountsResponse().accounts[0]!,
          account_id: "separate-gold",
          name: "American Express Gold Card",
          mask: "9876",
          type: "credit",
          subtype: "credit card",
        },
      ],
    });
  });
  await assert.rejects(
    h.api.budget.plaidExchange({
      publicToken: "duplicate-public-token",
      metadata: {
        institution: { institution_id: "ins-amex" },
        accounts: [
          { id: "new-gold", name: "American Express Gold Card", mask: "1234" },
          { id: "new-platinum", name: "Platinum Card", mask: "5678" },
        ],
      },
    }),
    /already connected.*Choose shared accounts/i,
  );
  assert.equal(fetcher.mock.callCount(), 0);
  assert.equal((await h.state()).connections.length, 1);
  await assert.rejects(
    h.api.budget.plaidExchange({
      publicToken: "missing-mask-public-token",
      metadata: {
        institution: { institution_id: "ins-amex" },
        accounts: [
          {
            id: "unknown-gold",
            name: "American Express Gold Card",
            mask: null,
          },
        ],
      },
    }),
    /already connected.*Choose shared accounts/i,
  );
  assert.equal(fetcher.mock.callCount(), 0);
  await h.api.budget.plaidExchange({
    publicToken: "separate-bank-login",
    metadata: {
      institution: { institution_id: "ins-amex" },
      accounts: [
        {
          id: "separate-gold",
          name: "American Express Gold Card",
          mask: "9876",
        },
      ],
    },
  });
  assert.deepEqual(plaidRequests(fetcher), [
    ["/item/public_token/exchange", undefined],
    ["/accounts/get", "duplicate-token"],
  ]);
  assert.equal((await h.state()).connections.length, 2);
});

void test("Link completion treats a same-named card with a different account type as a different account", async () => {
  const h = await storedGoldCard();
  const requests: string[] = [];
  mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    const path = requestUrl(url).pathname;
    requests.push(path);
    if (path === "/item/public_token/exchange")
      return Response.json({
        access_token: "savings-token",
        item_id: `savings-${run}`,
      });
    return Response.json({
      item: {
        institution_id: "ins-amex",
        institution_name: "American Express",
      },
      accounts: [
        {
          ...accountsResponse().accounts[0]!,
          account_id: "gold-savings",
          name: "American Express Gold Card",
          mask: "1234",
          type: "depository",
          subtype: "savings",
        },
      ],
    });
  });
  const metadata = (type: string, subtype: string) => ({
    institution: { institution_id: "ins-amex" },
    accounts: [
      {
        id: "gold-again",
        name: "American Express Gold Card",
        mask: "1234",
        type,
        subtype,
      },
    ],
  });
  await assert.rejects(
    h.api.budget.plaidExchange({
      publicToken: "same-card",
      metadata: metadata("credit", "credit card"),
    }),
    /already connected.*Choose shared accounts/i,
    "the same name, mask, type, and subtype is the connected card",
  );
  assert.deepEqual(requests, [], "a duplicate is refused before the exchange");
  await h.api.budget.plaidExchange({
    publicToken: "savings-account",
    metadata: metadata("depository", "savings"),
  });
  assert.deepEqual(requests, ["/item/public_token/exchange", "/accounts/get"]);
  assert.equal((await h.state()).connections.length, 2);
});

void test("a second Plaid connection cannot add the same Amex card to the budget again", async (t) => {
  pinSetupDay(t);
  const h = await harness();
  let exchanges = 0;
  const card = (newConnection: boolean) => ({
    ...accountsResponse().accounts[0]!,
    account_id: newConnection ? "amex-gold-new" : "amex-gold-old",
    name: "American Express Gold Card",
    type: "credit",
    subtype: "credit card",
    balances: {
      ...accountsResponse().accounts[0]!.balances,
      current: 435.08,
    },
  });
  const accounts = (newConnection: boolean) => [
    card(newConnection),
    ...(newConnection
      ? [
          {
            ...card(true),
            account_id: "amex-platinum",
            name: "Platinum Card",
            balances: { ...card(true).balances, current: 237.21 },
          },
        ]
      : []),
  ];
  mockPlaid(async (url: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(init?.body as string) as {
      access_token?: string;
    };
    const newConnection = request.access_token === "fixture-amex-new";
    switch (requestUrl(url).pathname) {
      case "/item/public_token/exchange":
        assert.equal(++exchanges, 1);
        return Response.json({
          access_token: "fixture-amex-old",
          item_id: h.connection.itemId,
        });
      case "/accounts/get":
        return Response.json({
          accounts: accounts(newConnection),
          item: { institution_id: "ins-amex", institution_name: "Amex" },
        });
      case "/transactions/sync":
        return Response.json({
          added: [],
          modified: [],
          removed: [],
          accounts: accounts(newConnection),
          next_cursor: "amex-cursor",
          has_more: false,
          transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
        });
      default:
        throw new Error("Unexpected provider request");
    }
  });
  const first = await h.api.budget.plaidExchange({
    publicToken: "first",
    metadata: {
      institution: { institution_id: "ins-amex" },
      accounts: [
        {
          id: "amex-gold-old",
          name: "American Express Gold Card",
          mask: "1234",
        },
      ],
    },
  });
  await h.api.budget.sync();
  const setup = async (
    connectionId: string,
    accounts: {
      providerAccountId: string;
      name: string;
      expectedBalance: number;
    }[],
  ) =>
    h.api.budget.setupBankAccounts({
      connectionId,
      operationId: randomUUID(),
      expectedRevision: await h.revision(),
      accounts,
    });
  await setup(first.id, [
    {
      providerAccountId: "amex-gold-old",
      name: "My Gold Card",
      expectedBalance: 435.08,
    },
  ]);
  // A duplicate connection saved before the Link guard was introduced.
  const second = await db.bankConnection.create({
    data: {
      clerkUserId: alice,
      itemId: `legacy-amex-${run}`,
      encryptedToken: encryptBankToken("fixture-amex-new", alice),
      imports: {},
      accountMappings: {},
    },
  });
  await h.api.budget.plaidReconnect({ connectionId: second.id });
  await h.api.budget.sync();
  const platinum = {
    providerAccountId: "amex-platinum",
    name: "My Platinum Card",
    expectedBalance: 237.21,
  };
  await assert.rejects(
    setup(second.id, [
      platinum,
      {
        providerAccountId: "amex-gold-new",
        name: "My Gold Card",
        expectedBalance: 435.08,
      },
    ]),
    /already.*linked|already.*added/i,
  );
  const saved = await h.state();
  assert.deepEqual(
    saved
      .view!.accounts.filter((account) => !isCounterparty(account))
      .map(({ name, balance }) => ({ name, balance })),
    [{ name: "My Gold Card", balance: -43508 }],
  );
  await setup(second.id, [platinum]);
  const withPlatinum = await h.state();
  assert.deepEqual(
    withPlatinum
      .view!.accounts.filter((account) => !isCounterparty(account))
      .map(({ name, balance }) => ({ name, balance })),
    [
      { name: "My Gold Card", balance: -43508 },
      { name: "My Platinum Card", balance: -23721 },
    ],
  );
});

void test("account details are backward compatible and never return import history", () => {
  assert.deepEqual(
    bankAccountDetails({
      records: [],
      resolved: {},
      errors: { private: "sensitive import" },
    }),
    {
      accounts: [],
      institutionId: null,
      institutionName: null,
      transactionStatus: null,
      synchronizedAccountIds: [],
    },
  );
});

void test("sandbox Link response omits redirectUri when no redirect is configured", async () => {
  const h = await harness();
  process.env.PLAID_ENV = "sandbox";
  delete process.env.PLAID_REDIRECT_URI;
  mockPlaid(async () =>
    Response.json({
      link_token: "link-sandbox",
      expiration: "2026-10-20T12:00:00Z",
    }),
  );
  assert.deepEqual(await linkBankToken(h.db, alice), {
    linkToken: "link-sandbox",
    expiration: "2026-10-20T12:00:00Z",
  });
});

void test("successful public token exchange remains saved if account metadata is temporarily unavailable", async () => {
  const h = await harness();
  mockPlaid(async (url: string | URL | Request) => {
    if (requestUrl(url).pathname === "/item/public_token/exchange")
      return Response.json({
        access_token: "new-private-token",
        item_id: h.connection.itemId,
      });
    return Response.json(
      {
        error_code: "INSTITUTION_NOT_RESPONDING",
        error_message: "private provider details",
      },
      { status: 400 },
    );
  });
  const result = await exchangeBankToken(
    h.db,
    alice,
    "public-token",
    linkMetadata(),
  );
  assert.equal(result.id, h.connection.id);
  assert.match(result.warning!, /bank is connected/);
  assert.equal(
    decryptBankToken((await h.saved()).encryptedToken, alice),
    "new-private-token",
  );
  assert.ok(!JSON.stringify(result).includes("private provider details"));
  assert.deepEqual((await h.details()).accounts, []);
});

void test("bank sync updates cached account details without creating ledger accounts or balances", async () => {
  const h = await harness();
  mockPlaid(async (url: string | URL | Request) => {
    if (requestUrl(url).pathname === "/transactions/sync")
      return Response.json({
        added: [],
        modified: [],
        removed: [],
        next_cursor: "next",
        has_more: false,
        accounts: accountsResponse().accounts,
        transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
      });
    assert.equal(requestUrl(url).pathname, "/accounts/get");
    return Response.json(accountsResponse());
  });
  assert.deepEqual(await h.sync(), {
    imported: 0,
    updated: 0,
  });
  const state = await h.state();
  const details = state.connections[0]!;
  assert.equal(details.error, null);
  assert.equal(details.accounts[0]!.availableBalance, 100);
  assert.deepEqual(
    state.view!.budget.accounts.filter((account) => !isCounterparty(account)),
    [],
  );
  assert.deepEqual(details.synchronizedAccountIds, ["provider-checking"]);
});

void test("opening metadata uses the balance paired with sync activity rather than a newer accounts/get balance", async () => {
  const h = await harness();
  mockPlaid(async (url: string | URL | Request) => {
    const result = accountsResponse();
    result.accounts[0]!.balances.current =
      requestUrl(url).pathname === "/transactions/sync" ? 100 : 80;
    if (requestUrl(url).pathname === "/transactions/sync")
      return Response.json({
        added: [],
        modified: [],
        removed: [],
        accounts: result.accounts,
        next_cursor: "same",
        has_more: false,
        transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
      });
    return Response.json(result);
  });
  await syncBanks(h.db, alice);
  const details = await h.details();
  assert.equal(details.accounts[0]!.currentBalance, 100);
  assert.deepEqual(details.synchronizedAccountIds, ["provider-checking"]);
});

void test("a prior sync balance is retained only when its cursor and account activity are unchanged", async () => {
  const h = await harness();
  let updates = 0;
  mockPlaid(async (url: string | URL | Request) => {
    if (requestUrl(url).pathname === "/transactions/sync") {
      updates++;
      return Response.json({
        added: [],
        modified: [],
        removed: [],
        accounts: updates === 1 ? accountsResponse().accounts : [],
        next_cursor: updates < 3 ? "same" : "new",
        has_more: false,
        transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
      });
    }
    const result = accountsResponse();
    result.accounts[0]!.balances.current = 80;
    return Response.json(result);
  });
  await h.sync();
  await h.sync();
  const retained = await h.details();
  assert.equal(retained.accounts[0]!.currentBalance, 123.45);
  assert.deepEqual(retained.synchronizedAccountIds, ["provider-checking"]);
  await h.sync();
  const refreshed = await h.details();
  assert.equal(refreshed.accounts[0]!.currentBalance, 80);
  assert.deepEqual(refreshed.synchronizedAccountIds, []);
});

void test("an account delta without its matching sync balance invalidates the prior balance source", async () => {
  const h = await harness();
  let updates = 0;
  mockPlaid(async (url: string | URL | Request) => {
    if (requestUrl(url).pathname === "/transactions/sync") {
      updates++;
      return Response.json({
        added: [],
        modified: [],
        removed:
          updates === 1
            ? []
            : [{ transaction_id: "unknown", account_id: "provider-checking" }],
        accounts: updates === 1 ? accountsResponse().accounts : [],
        next_cursor: "same",
        has_more: false,
        transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
      });
    }
    return Response.json(accountsResponse());
  });
  await syncBanks(h.db, alice);
  assert.deepEqual((await h.details()).synchronizedAccountIds, [
    "provider-checking",
  ]);
  await syncBanks(h.db, alice);
  assert.deepEqual((await h.details()).synchronizedAccountIds, []);
});

function syncPages(
  pages: Record<string, unknown>[],
  response = accountsResponse(),
) {
  const requests: Record<string, unknown>[] = [];
  const fetcher = mockPlaid(async (url, init) => {
    const path = requestUrl(url).pathname;
    if (path === "/accounts/get") return Response.json(response);
    assert.equal(path, "/transactions/sync");
    const page = pages[requests.length];
    requests.push(JSON.parse(init!.body as string) as Record<string, unknown>);
    assert.ok(page, "Unexpected transaction sync");
    return Response.json({
      added: [],
      modified: [],
      removed: [],
      accounts: response.accounts,
      has_more: false,
      transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
      ...page,
    });
  });
  test.after(() => {
    assert.deepEqual(
      fetcher.mock.calls
        .map(({ arguments: [url] }) => requestUrl(url).pathname)
        .sort(),
      pages
        .flatMap(() => ["/item/get", "/transactions/sync", "/accounts/get"])
        .sort(),
    );
  });
  return requests;
}

void test("a non-USD transaction is quarantined for review while the rest of the sync applies", async () => {
  const h = await harness();
  await h.setMappings({
    "provider-checking": { accountId: "cash", startDate: "2026-10-01" },
  });
  const warn = mock.method(console, "warn", () => undefined);
  const requests = syncPages([
    {
      added: [
        plaidTransaction(),
        plaidTransaction({
          transaction_id: "eur-dinner",
          amount: 42.1,
          iso_currency_code: "EUR",
          name: "Bistro Paris",
        }),
      ],
      next_cursor: "after-eur",
    },
    { next_cursor: "after-eur" },
  ]);
  assert.deepEqual(await h.sync(), {
    imported: 1,
    updated: 0,
  });
  assert.equal((await h.details()).error, null);
  const inbox = await bankInbox(h.db, alice);
  assert.deepEqual(
    inbox.map((item) => [item.payee, item.quarantined]),
    [
      ["Coffee shop", false],
      ["Bistro Paris", true],
    ],
  );
  const quarantined = inbox[1]!;
  assert.equal(quarantined.amount, 0);
  assert.equal(quarantined.date, "2026-10-20");
  assert.match(quarantined.error ?? "", /EUR 42\.10.*US dollars/);
  assert.ok(
    warn.mock.calls.some((call) =>
      JSON.stringify(call.arguments).includes("eur-dinner"),
    ),
  );
  assert.ok(
    !warn.mock.calls.some((call) =>
      JSON.stringify(call.arguments).includes("Bistro Paris"),
    ),
    "logs leave out merchant details",
  );
  assert.deepEqual(await h.sync(), {
    imported: 0,
    updated: 0,
  });
  assert.equal(requests.at(-1)!.cursor, "after-eur");
});

void test("malformed sync records are quarantined or skipped without blocking the cursor", async (t) => {
  const h = await harness();
  await h.setMappings({
    "provider-checking": { accountId: "cash", startDate: "2026-10-01" },
  });
  mock.method(console, "warn", () => undefined);
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-11-05T19:00:00.000Z"),
  });
  const requests = syncPages([
    {
      added: [
        plaidTransaction(),
        plaidTransaction({
          transaction_id: "crypto",
          iso_currency_code: null,
          unofficial_currency_code: "BTC",
        }),
        plaidTransaction({ transaction_id: "fraction", amount: 1.234 }),
        plaidTransaction({ transaction_id: "bad-date", date: "2026-02-30" }),
        { account_id: "provider-checking", amount: 3 },
      ],
      modified: [plaidTransaction({ transaction_id: "nameless", name: "" })],
      removed: [{ account_id: "provider-checking" }],
      next_cursor: "after-malformed",
    },
    { next_cursor: "after-malformed" },
  ]);
  assert.deepEqual(await h.sync(), {
    imported: 1,
    updated: 0,
  });
  const quarantined = (await bankInbox(h.db, alice)).filter(
    (item) => item.quarantined,
  );
  assert.equal(quarantined.length, 4);
  for (const [id, payee, date, reason] of [
    ["crypto", "Coffee shop", "2026-10-20", /BTC.*US dollars/],
    ["fraction", "Coffee shop", "2026-10-20", /can't read/],
    ["bad-date", "Coffee shop", "2026-11-05", /can't read/],
    ["nameless", "Unreadable bank transaction", "2026-10-20", /can't read/],
  ] as const) {
    const item = quarantined.find(
      (entry) =>
        entry.logicalId === `plaid-quarantine:${h.connection.id}:${id}`,
    );
    assert.ok(item, id);
    assert.equal(item.payee, payee);
    assert.equal(item.date, date);
    assert.match(item.error ?? "", reason);
  }
  assert.deepEqual(await h.sync(), {
    imported: 0,
    updated: 0,
  });
  assert.equal(requests.at(-1)!.cursor, "after-malformed");
});

void test("a posted purchase authorized near a pending one at the same merchant is held for match review", async () => {
  const h = await linkedHarness();
  syncPages([
    {
      added: [
        plaidTransaction({
          transaction_id: "deli-pending",
          pending: true,
          amount: 12.5,
          date: "2026-10-20",
          authorized_date: "2026-10-20",
          name: "CORNER DELI 0412",
          merchant_name: "Corner Deli",
        }),
      ],
      next_cursor: "pending",
    },
    {
      added: [
        ...["2026-10-21", "2026-10-28"].map((authorized_date) =>
          plaidTransaction({
            transaction_id: `deli-${authorized_date}`,
            amount: 12.5,
            date: "2026-10-29",
            authorized_date,
            name: "CORNER DELI SAN FRANCISCO",
            merchant_name: "Corner Deli",
          }),
        ),
      ],
      next_cursor: "posted",
    },
  ]);
  await syncBanks(h.db, alice);
  await syncBanks(h.db, alice);
  assert.deepEqual(
    (await bankInbox(h.db, alice))
      .map((item) => [
        item.logicalId,
        item.payee,
        item.date,
        item.needsMatchReview,
      ])
      .sort(),
    [
      [
        `plaid:${h.connection.id}:deli-2026-10-21`,
        "Corner Deli",
        "2026-10-29",
        true,
      ],
      [
        `plaid:${h.connection.id}:deli-2026-10-28`,
        "Corner Deli",
        "2026-10-29",
        false,
      ],
      [
        `plaid:${h.connection.id}:deli-pending`,
        "Corner Deli",
        "2026-10-20",
        false,
      ],
    ],
  );
});

void test("a quarantined transaction leaves review once the bank fixes, removes, or the user dismisses it", async () => {
  const h = await harness();
  await h.setMappings({
    "provider-checking": { accountId: "cash", startDate: "2026-10-01" },
  });
  mock.method(console, "warn", () => undefined);
  const eur = (id: string) =>
    plaidTransaction({ transaction_id: id, iso_currency_code: "EUR" });
  syncPages([
    {
      added: [eur("fixed"), eur("removed"), eur("dismissed")],
      next_cursor: "1",
    },
    {
      modified: [plaidTransaction({ transaction_id: "fixed" })],
      removed: [{ transaction_id: "removed", account_id: "provider-checking" }],
      next_cursor: "2",
    },
    { modified: [eur("dismissed")], next_cursor: "3" },
    {
      modified: [
        plaidTransaction({
          transaction_id: "dismissed",
          amount: 9,
          iso_currency_code: "GBP",
        }),
      ],
      next_cursor: "4",
    },
  ]);
  await syncBanks(h.db, alice);
  const quarantinedIds = async () =>
    (await bankInbox(h.db, alice))
      .filter((item) => item.quarantined)
      .map((item) => item.logicalId);
  assert.equal((await quarantinedIds()).length, 3);
  await syncBanks(h.db, alice);
  assert.equal((await quarantinedIds()).length, 1);
  assert.ok(
    (await bankInbox(h.db, alice)).some(
      (item) => !item.quarantined && item.logicalId.includes("fixed"),
    ),
  );
  const [dismissed] = await quarantinedIds();
  await resolveImport(h.db, alice, {
    connectionId: h.connection.id,
    logicalId: dismissed!,
    expectedRevision: await h.revision(),
    ignore: true,
  });
  assert.deepEqual(await quarantinedIds(), []);
  await h.sync();
  assert.deepEqual(await quarantinedIds(), [], "the same fact stays dismissed");
  await syncBanks(h.db, alice);
  assert.deepEqual(
    await quarantinedIds(),
    [dismissed],
    "a changed fact needs review again",
  );
});

// Saves a bank import from the inbox as the register's editor does, with
// the category the user chose.
async function saveImport(
  h: Awaited<ReturnType<typeof harness>>,
  logicalId: string,
  // Absent for Ready to Assign.
  categoryId?: string,
) {
  const item = (await bankInbox(h.db, alice)).find(
    (entry) => entry.logicalId === logicalId,
  )!;
  await resolveImport(h.db, alice, {
    connectionId: item.connectionId,
    logicalId: item.logicalId,
    expectedFingerprint: item.fingerprint,
    expectedRevision: await h.revision(),
    ignore: false,
    command: {
      type: "transaction.upsert",
      id: randomUUID(),
      transactionId: randomUUID(),
      accountId: item.accountId!,
      date: item.date,
      amount: item.amount,
      payee: item.payee,
      categoryId,
      status: item.pending ? "pending" : "posted",
    },
  });
}

const groceryRun = (id: string, date: string, overrides = {}) =>
  plaidTransaction({
    transaction_id: id,
    date,
    amount: 42.1,
    name: "TRADER JOE'S #552 SAN FRANCISCO CA",
    merchant_name: "Trader Joe's",
    ...overrides,
  });

async function cardPaymentHarness(pages: Record<string, unknown>[]) {
  const h = await linkedHarness();
  await h.setBook(
    execute(await h.book(), alice, {
      type: "account.add",
      id: "visa",
      accountId: "visa",
      name: "Visa",
      kind: "credit",
      openingBalance: -20_000,
      date: "2026-10-01",
    }),
  );
  await h.setMappings({
    "provider-checking": { accountId: "cash", startDate: "2026-10-01" },
    "provider-visa": { accountId: "visa", startDate: "2026-10-01" },
  });
  const response = accountsResponse();
  response.accounts.push({
    ...response.accounts[0]!,
    account_id: "provider-visa",
    name: "Visa",
    mask: "7087",
    type: "credit",
    subtype: "credit card",
  });
  syncPages(pages, response);
  return h;
}

const cardPaymentFacts = () => [
  plaidTransaction({
    transaction_id: "checking-payment",
    amount: 50,
    name: "CHASE CREDIT CARD AUTOPAY",
    date: "2026-10-25",
  }),
  plaidTransaction({
    transaction_id: "visa-payment",
    account_id: "provider-visa",
    amount: -50,
    name: "AUTOMATIC PAYMENT - THANK",
    date: "2026-10-26",
  }),
];

void test("a card payment across posting months consumes its reserve when cash leaves", async () => {
  for (const [cashDate, cardDate, october, november] of [
    ["2026-10-31", "2026-11-01", 5_000, 5_000],
    ["2026-11-01", "2026-10-31", 10_000, 5_000],
  ] as const) {
    const facts = cardPaymentFacts();
    const h = await cardPaymentHarness([
      {
        added: [
          { ...facts[0], date: cashDate },
          { ...facts[1], date: cardDate },
        ],
        next_cursor: "month-boundary",
      },
    ]);
    const category = (await h.state()).view!.budget.categories.find(
      (item) => item.pairedAccountId === "visa",
    )!;
    await h.setBook(
      execute(await h.book(), alice, {
        type: "assign.set",
        id: "fund-card",
        categoryId: category.id,
        month: "2026-10",
        amount: 10_000,
      }),
    );
    await syncBanks(h.db, alice);
    for (const [month, available] of [
      ["2026-10", october],
      ["2026-11", november],
    ] as const) {
      const view = (await h.api.budget.state({ month })).view!;
      assert.equal(
        view.readyToAssign,
        0,
        `${cashDate}/${cardDate}: ${month} Ready to Assign`,
      );
      assert.equal(
        view.categories.find((item) => item.id === category.id)!.available,
        available,
      );
    }
  }
});

function visaPayment(payments: Transaction[], debitId: string) {
  const paid = payments.find((payment) => payment.providerId === debitId);
  assert.ok(paid?.linkedId, `Missing payment link for ${debitId}`);
  assert.equal(paid.accountId, "cash");
  const pair = payments.filter((payment) => payment.linkedId === paid.linkedId);
  assert.equal(pair.length, 2);
  const received = pair.find((payment) => payment.accountId === "visa");
  assert.ok(received);
  return { paid, received };
}

void test("bank sync recognizes a card payment's original checking source and links both imports once", async () => {
  const h = await cardPaymentHarness([
    { added: cardPaymentFacts(), next_cursor: "payment" },
    { next_cursor: "payment" },
  ]);
  await syncBanks(h.db, alice);
  const read = await h.state();
  const payments = read.view!.budget.transactions.filter(
    (item) => item.kind === "card-payment" && !item.removed,
  );
  assert.equal(payments.length, 2);
  const { paid, received } = visaPayment(payments, "checking-payment");
  assert.deepEqual([paid.amount, received.amount], [-5_000, 5_000]);
  assert.deepEqual([paid.date, received.date], ["2026-10-25", "2026-10-26"]);
  assert.equal(received.providerId, "visa-payment");
  assert.deepEqual([paid.reviewed, received.reviewed], [false, false]);
  assert.deepEqual(await bankInbox(h.db, alice), []);
  await h.sync();
  assert.deepEqual(
    (await h.state()).view!.budget.transactions.filter(
      ({ kind }) => kind === "card-payment",
    ),
    payments,
  );
  await h.api.budget.execute({
    command: {
      type: "transaction.upsert",
      id: "edit-payment",
      transactionId: received.id,
      accountId: "visa",
      transferAccountId: "cash",
      date: received.date,
      amount: received.amount,
      payee: received.payee,
      status: "posted",
      revision: received.revision + 1,
    },
    baseRevision: await h.revision(),
    clientId: "payment-review",
  });
  const edited = (await h.state()).view!.budget.transactions;
  assert.equal(edited.find((item) => item.id === paid.id)!.date, "2026-10-25");
});

void test("two distinct card payments of the same amount both link on successive updates", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    { added: facts, next_cursor: "first-payment" },
    {
      added: [
        { ...facts[0], transaction_id: "second-checking", date: "2026-10-27" },
        { ...facts[1], transaction_id: "second-visa", date: "2026-10-28" },
      ],
      next_cursor: "second-payment",
    },
  ]);
  await syncBanks(h.db, alice);
  await syncBanks(h.db, alice);
  const payments = (await h.state()).view!.budget.transactions.filter(
    (item) => item.kind === "card-payment" && !item.removed,
  );
  assert.equal(payments.length, 4);
  assert.equal(
    visaPayment(payments, "checking-payment").received.providerId,
    "visa-payment",
  );
  assert.equal(
    visaPayment(payments, "second-checking").received.providerId,
    "second-visa",
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("bank entries attach to an existing manual card payment without creating another pair", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    { added: [facts[0]], next_cursor: "cash-posted" },
    { added: [facts[1]], next_cursor: "card-posted" },
  ]);
  const manual = execute(await h.book(), alice, {
    type: "transaction.upsert",
    id: "manual-payment",
    transactionId: "manual-cash",
    accountId: "cash",
    transferAccountId: "visa",
    date: "2026-10-24",
    amount: -5_000,
    payee: "Visa",
  });
  // Older manual payments were reviewed but did not attribute history entries.
  for (const transaction of manual.budgets[alice]!.transactions.filter(
    ({ linkedId }) => linkedId === "manual-payment",
  ))
    for (const entry of transaction.history) delete entry.actorId;
  await h.setBook(manual);
  await syncBanks(h.db, alice);
  let transactions = (await h.state()).view!.budget.transactions.filter(
    ({ kind }) => kind === "card-payment",
  );
  assert.equal(transactions.length, 2);
  assert.ok(transactions.every((item) => item.linkedId === "manual-payment"));
  assert.equal(
    transactions.find((item) => item.id === "manual-cash")!.providerId,
    "checking-payment",
  );
  assert.equal(
    transactions.find((item) => item.accountId === "visa")!.date,
    "2026-10-24",
    "the other bank has not posted yet",
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
  await syncBanks(h.db, alice);
  transactions = (await h.state()).view!.budget.transactions.filter(
    ({ kind }) => kind === "card-payment",
  );
  assert.equal(transactions.length, 2);
  assert.deepEqual(
    transactions.map((item) => [item.accountId, item.date, item.providerId]),
    [
      ["cash", "2026-10-25", "checking-payment"],
      ["visa", "2026-10-26", "visa-payment"],
    ],
  );
  assert.ok(transactions.every((item) => item.linkedId === "manual-payment"));
  assert.ok(
    transactions.every((item) => item.reviewed),
    "matching bank facts preserves an existing manual payment's reviewed status",
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("explicitly linking payment imports attaches their bank identities to the existing pair", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    {
      added: [
        { ...facts[0], name: "ONLINE PAYMENT" },
        { ...facts[1], date: "2026-10-25", name: "ACH CREDIT" },
      ],
      next_cursor: "unrecognized",
    },
    {
      added: [
        { ...facts[0], transaction_id: "later-cash", date: "2026-10-27" },
        { ...facts[1], transaction_id: "later-card", date: "2026-10-28" },
      ],
      next_cursor: "later",
    },
  ]);
  await syncBanks(h.db, alice);
  await h.api.budget.execute({
    command: {
      type: "transaction.upsert",
      id: "entered-payment",
      transactionId: "entered-cash",
      accountId: "cash",
      transferAccountId: "visa",
      date: "2026-10-25",
      amount: -5_000,
      payee: "Visa",
    },
    baseRevision: await h.revision(),
    clientId: "manual-payment",
  });
  const inbox = await bankInbox(h.db, alice);
  assert.deepEqual(inbox.map((item) => item.logicalId).sort(), [
    `plaid:${h.connection.id}:checking-payment`,
    `plaid:${h.connection.id}:visa-payment`,
  ]);
  for (const item of inbox) {
    const transaction = (await h.state()).view!.budget.transactions.find(
      (entry) =>
        entry.accountId === item.accountId &&
        entry.linkedId === "entered-payment",
    )!;
    await resolveImport(h.db, alice, {
      connectionId: item.connectionId,
      logicalId: item.logicalId,
      existingTransactionId: transaction.id,
      expectedFingerprint: item.fingerprint,
      expectedRevision: await h.revision(),
      ignore: false,
    });
  }
  const transactions = (await h.state()).view!.budget.transactions.filter(
    ({ linkedId }) => linkedId === "entered-payment",
  );
  assert.equal(transactions.length, 2);
  assert.equal(
    transactions.find((item) => item.accountId === "cash")!.providerId,
    "checking-payment",
  );
  assert.equal(
    transactions.find((item) => item.accountId === "visa")!.providerId,
    "visa-payment",
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
  // Earlier explicit links lived in import resolutions without provider tags.
  const legacy = await h.book();
  for (const transaction of legacy.budgets[alice]!.transactions.filter(
    ({ linkedId }) => linkedId === "entered-payment",
  ))
    delete transaction.providerId;
  await h.setBook(legacy);
  await syncBanks(h.db, alice);
  const later = (await h.state()).view!.budget.transactions.filter(
    ({ kind }) => kind === "card-payment",
  );
  assert.equal(
    later.length,
    4,
    "a resolved older pair cannot consume a distinct later payment",
  );
  assert.equal(
    later.find((item) => item.id === "entered-cash")!.providerId,
    undefined,
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("linking an existing tracking transfer preserves its spending or Ready to Assign category", async () => {
  for (const amount of [-2_000, 2_000]) {
    const h = await linkedHarness();
    let book = execute(await h.book(), alice, {
      type: "account.add",
      id: "broker",
      accountId: "broker",
      name: "Broker",
      kind: "tracking",
      openingBalance: 10_000,
      date: "2026-10-01",
    });
    book = execute(book, alice, {
      type: "transaction.upsert",
      id: "manual-tracking",
      transactionId: "tracking-cash",
      accountId: "cash",
      transferAccountId: "broker",
      date: "2026-10-20",
      amount,
      payee: "Broker",
      categoryId: amount < 0 ? "dining" : READY_TO_ASSIGN,
    });
    await h.setBook(book);
    const before = (await h.state()).view!;
    syncPages([
      {
        added: [
          plaidTransaction({
            transaction_id: "tracking-bank",
            amount: -amount / 100,
          }),
        ],
        next_cursor: "tracking",
      },
    ]);
    await syncBanks(h.db, alice);
    const [item] = await bankInbox(h.db, alice);
    await resolveImport(h.db, alice, {
      connectionId: item!.connectionId,
      logicalId: item!.logicalId,
      existingTransactionId: "tracking-cash",
      expectedFingerprint: item!.fingerprint,
      expectedRevision: await h.revision(),
      ignore: false,
    });
    const after = (await h.state()).view!;
    assert.equal(after.readyToAssign, before.readyToAssign);
    assert.equal(
      after.categories.find((category) => category.id === "dining")!.available,
      before.categories.find((category) => category.id === "dining")!.available,
    );
    const linked = after.budget.transactions.find(
      (transaction) => transaction.id === "tracking-cash",
    )!;
    assert.equal(linked.providerId, "tracking-bank");
    assert.equal(linked.categoryId, amount < 0 ? "dining" : undefined);
    assert.deepEqual(await bankInbox(h.db, alice), []);
  }
});

void test("an awaiting manual payment does not steal the bank entry of a second same-amount payment", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    { added: [facts[0]], next_cursor: "first-cash" },
    {
      added: [
        { ...facts[0], transaction_id: "second-cash", date: "2026-10-27" },
        { ...facts[1], transaction_id: "second-card", date: "2026-10-28" },
      ],
      next_cursor: "ambiguous",
    },
  ]);
  await h.setBook(
    execute(await h.book(), alice, {
      type: "transaction.upsert",
      id: "manual-first",
      transactionId: "manual-first-cash",
      accountId: "cash",
      transferAccountId: "visa",
      date: "2026-10-24",
      amount: -5_000,
      payee: "Visa",
    }),
  );
  await syncBanks(h.db, alice);
  assert.equal(
    (await h.state()).view!.budget.transactions.find(
      (item) => item.id === "manual-first-cash",
    )!.providerId,
    "checking-payment",
  );
  await syncBanks(h.db, alice);
  const transactions = (await h.state()).view!.budget.transactions.filter(
    ({ kind }) => kind === "card-payment",
  );
  assert.equal(transactions.length, 2);
  assert.equal(
    transactions.find((item) => item.id === "manual-first-cash")!.providerId,
    "checking-payment",
  );
  assert.equal(
    transactions.find((item) => item.accountId === "visa")!.providerId,
    undefined,
  );
  assert.deepEqual(
    (await bankInbox(h.db, alice)).map((item) => item.logicalId).sort(),
    [
      `plaid:${h.connection.id}:second-card`,
      `plaid:${h.connection.id}:second-cash`,
    ],
  );
});

async function savePayment(
  h: Harness,
  payment: {
    id: string;
    transactionId: string;
    accountId: string;
    transferAccountId: string;
  },
) {
  const [item] = await bankInbox(h.db, alice);
  assert.ok(item);
  assert.equal(item.accountId, payment.accountId);
  await resolveImport(h.db, alice, {
    connectionId: item.connectionId,
    logicalId: item.logicalId,
    expectedRevision: await h.revision(),
    expectedFingerprint: item.fingerprint,
    ignore: false,
    command: {
      type: "transaction.upsert",
      ...payment,
      date: item.date,
      amount: item.amount,
      payee: item.payee,
    },
  });
}

void test("a saved payment destination recognizes the next bank payee before its counterpart arrives", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    {
      added: [
        { ...facts[0], amount: 10, date: "2026-10-12", name: "ONLINE PAYMENT" },
      ],
      next_cursor: "first",
    },
    {
      added: [
        {
          ...facts[0],
          transaction_id: "next-cash",
          amount: 20,
          date: "2026-10-20",
          name: "ONLINE PAYMENT",
        },
      ],
      next_cursor: "next",
    },
    {
      added: [
        {
          ...facts[1],
          transaction_id: "next-card",
          amount: -20,
          date: "2026-10-21",
        },
      ],
      next_cursor: "counterpart",
    },
  ]);
  await syncBanks(h.db, alice);
  await savePayment(h, {
    id: "choose-payment",
    transactionId: "chosen-cash",
    accountId: "cash",
    transferAccountId: "visa",
  });
  await syncBanks(h.db, alice);
  let transactions = (await h.state()).view!.budget.transactions.filter(
    (entry) => entry.kind === "card-payment" && !entry.removed,
  );
  const { paid: next, received: counterpart } = visaPayment(
    transactions,
    "next-cash",
  );
  assert.equal(counterpart.providerId, undefined);
  assert.equal(
    counterpart.cleared,
    false,
    "the inferred other entry has not cleared its bank yet",
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
  await syncBanks(h.db, alice);
  transactions = (await h.state()).view!.budget.transactions.filter(
    (entry) => entry.kind === "card-payment" && !entry.removed,
  );
  assert.equal(transactions.length, 4);
  assert.equal(
    transactions.find((entry) => entry.id === counterpart.id)!.providerId,
    "next-card",
  );
  assert.equal(
    transactions.find((entry) => entry.id === next.id)!.date,
    "2026-10-20",
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

// The card has posted a payment that checking still shows as pending: the
// card's import recorded both sides, and the pending debit has arrived.
async function pendingPaymentDebit() {
  const facts = cardPaymentFacts();
  const pendingDebit = {
    ...facts[0],
    transaction_id: "next-cash-pending",
    pending: true,
    amount: 20,
    date: "2026-10-20",
    name: "ORIG CO NAME:CHASE CREDIT CARD ENTRY DESCR:AUTOPAY",
  };
  const h = await cardPaymentHarness([
    // An earlier payment establishes where this card's payments come from.
    { added: facts, next_cursor: "first" },
    {
      added: [
        {
          ...facts[1],
          transaction_id: "next-card",
          amount: -20,
          date: "2026-10-20",
        },
        pendingDebit,
      ],
      next_cursor: "card-posted",
    },
    {
      added: [
        {
          ...pendingDebit,
          transaction_id: "next-cash",
          pending_transaction_id: "next-cash-pending",
          pending: false,
          name: "CHASE CREDIT CARD AUTOPAY",
        },
      ],
      removed: [
        {
          transaction_id: "next-cash-pending",
          account_id: "provider-checking",
        },
      ],
      next_cursor: "cash-posted",
    },
  ]);
  await syncBanks(h.db, alice);
  // Reviewing the first payment is what makes its source a precedent.
  await h.api.budget.execute({
    command: {
      type: "transaction.approve",
      id: "approve-first-payment",
      transactionIds: (await h.state())
        .view!.budget.transactions.filter(
          (entry) => entry.kind === "card-payment",
        )
        .map((entry) => entry.id),
    },
    baseRevision: await h.revision(),
    clientId: "payment-review",
  });
  await syncBanks(h.db, alice);
  const payment = async () =>
    (await h.state())
      .view!.budget.transactions.filter(
        (entry) =>
          entry.kind === "card-payment" &&
          !entry.removed &&
          Math.abs(entry.amount) === 2_000,
      )
      .map(({ id, accountId, amount, providerId, cleared }) => ({
        id,
        accountId,
        amount,
        providerId,
        cleared,
      }))
      .sort((a, b) => a.amount - b.amount);
  const entries = await payment();
  assert.deepEqual(
    entries.map(({ accountId, amount, providerId, cleared }) => [
      accountId,
      amount,
      providerId,
      cleared,
    ]),
    [
      ["cash", -2_000, undefined, false],
      ["visa", 2_000, "next-card", true],
    ],
  );
  const [cashSide, cardSide] = entries;
  assert.ok(cashSide?.id && cardSide?.id);
  assert.notEqual(cashSide.id, cardSide.id);
  const inbox = await bankInbox(h.db, alice);
  assert.deepEqual(
    inbox.map((item) => [item.logicalId, item.pending]),
    [[`plaid:${h.connection.id}:next-cash-pending`, true]],
  );
  const pending = inbox[0]!;
  const enter = async (review?: "enter" | "unmatch") =>
    resolveImport(h.db, alice, {
      connectionId: pending.connectionId,
      logicalId: pending.logicalId,
      expectedRevision: await h.revision(),
      expectedFingerprint: pending.fingerprint,
      ignore: false,
      review,
      command: {
        type: "transaction.upsert",
        id: `enter-pending-debit-${review}`,
        transactionId: "own-activity",
        accountId: "cash",
        date: pending.date,
        amount: pending.amount,
        payee: pending.payee,
        categoryId: "dining",
        status: "pending",
      },
    });
  return {
    h,
    payment,
    cashSide,
    cardSide,
    pending,
    enter,
  };
}

void test("the pending bank debit of a recorded card payment is matched with it, can't be recorded again, and links when it posts", async () => {
  const { h, payment, cashSide, cardSide, pending, enter } =
    await pendingPaymentDebit();
  assert.equal(pending.matchedTransactionId, cashSide.id);
  for (const review of [undefined, "enter"] as const)
    await assert.rejects(
      enter(review),
      /is a card payment already in your register/,
    );
  assert.deepEqual(await payment(), [cashSide, cardSide]);
  await syncBanks(h.db, alice);
  assert.deepEqual(await payment(), [
    { ...cashSide, providerId: "next-cash", cleared: true },
    cardSide,
  ]);
  assert.equal(
    (await h.state()).view!.budget.transactions.some(
      (entry) => entry.id === "own-activity",
    ),
    false,
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("unmatching a pending bank debit enters it as its own activity, which its posted version follows instead of the payment", async () => {
  const { h, payment, cashSide, cardSide, enter } = await pendingPaymentDebit();
  await enter("unmatch");
  const own = async () => {
    const entry = (await h.state()).view!.budget.transactions.find(
      ({ id }) => id === "own-activity",
    )!;
    return {
      kind: entry.kind,
      amount: entry.amount,
      status: entry.status,
      providerId: entry.providerId,
    };
  };
  assert.deepEqual(await own(), {
    kind: "purchase",
    amount: -2_000,
    status: "pending",
    providerId: "next-cash-pending",
  });
  assert.deepEqual(await bankInbox(h.db, alice), []);
  await syncBanks(h.db, alice);
  assert.deepEqual(await own(), {
    kind: "purchase",
    amount: -2_000,
    status: "posted",
    providerId: "next-cash",
  });
  // The payment still waits for a bank debit of its own.
  assert.deepEqual(await payment(), [cashSide, cardSide]);
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("only a matched pending import can be unmatched", async () => {
  const h = await pendingImport();
  await assert.rejects(
    resolveImport(h.db, alice, { ...h.input, review: "unmatch" }),
    /does not apply/,
  );
});

void test("a card's established payment source wins over an unrelated checking outflow", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    {
      added: [{ ...facts[1], amount: -10, date: "2026-10-12" }],
      next_cursor: "first-card",
    },
    {
      added: [{ ...facts[0] }, { ...facts[1], transaction_id: "next-card" }],
      next_cursor: "next-payment",
    },
  ]);
  await h.setBook(
    execute(await h.book(), alice, {
      type: "account.add",
      id: "other-checking",
      accountId: "other-checking",
      name: "Other Checking",
      kind: "cash",
      openingBalance: 10_000,
      date: "2026-10-01",
    }),
  );
  await syncBanks(h.db, alice);
  await savePayment(h, {
    id: "choose-source",
    transactionId: "chosen-card",
    accountId: "visa",
    transferAccountId: "other-checking",
  });
  await syncBanks(h.db, alice);
  const transactions = (await h.state()).view!.budget.transactions;
  const received = transactions.find(
    (entry) => entry.providerId === "next-card",
  )!;
  const paid = transactions.find(
    (entry) => entry.id !== received.id && entry.linkedId === received.linkedId,
  )!;
  assert.equal(paid.accountId, "other-checking");
  assert.deepEqual(
    (await bankInbox(h.db, alice)).map((entry) => entry.accountId),
    ["cash"],
  );
});

void test("a bank payee used for multiple cards waits for an unambiguous imported counterpart", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    {
      added: [
        { ...facts[0], amount: 10, date: "2026-10-12", name: "ONLINE PAYMENT" },
      ],
      next_cursor: "visa",
    },
    {
      added: [
        {
          ...facts[0],
          transaction_id: "amex-cash",
          amount: 15,
          date: "2026-10-15",
          name: "ONLINE PAYMENT",
        },
      ],
      next_cursor: "amex",
    },
    {
      added: [
        {
          ...facts[0],
          transaction_id: "uncertain-cash",
          amount: 20,
          name: "ONLINE PAYMENT",
        },
      ],
      next_cursor: "uncertain",
    },
    {
      added: [{ ...facts[1], transaction_id: "certain-card", amount: -20 }],
      next_cursor: "certain",
    },
  ]);
  await h.setBook(
    execute(await h.book(), alice, {
      type: "account.add",
      id: "amex",
      accountId: "amex",
      name: "Amex",
      kind: "credit",
      openingBalance: -20_000,
      date: "2026-10-01",
    }),
  );
  await syncBanks(h.db, alice);
  await savePayment(h, {
    id: "choose-visa",
    transactionId: "cash-visa",
    accountId: "cash",
    transferAccountId: "visa",
  });
  await syncBanks(h.db, alice);
  const second = (await h.state()).view!.budget.transactions.find(
    (item) => item.providerId === "amex-cash",
  )!;
  await h.api.budget.execute({
    command: {
      type: "transaction.upsert",
      id: "correct-to-amex",
      transactionId: second.id,
      revision: second.revision + 1,
      accountId: "cash",
      transferAccountId: "amex",
      date: second.date,
      amount: second.amount,
      payee: second.payee,
    },
    baseRevision: await h.revision(),
    clientId: "payment-correction",
  });
  await syncBanks(h.db, alice);
  assert.equal(
    (await h.state()).view!.budget.transactions.filter(
      (item) => item.kind === "card-payment" && !item.removed,
    ).length,
    4,
    "the shared bank payee cannot choose a card on its own",
  );
  assert.equal((await bankInbox(h.db, alice)).length, 1);
  await syncBanks(h.db, alice);
  const transactions = (await h.state()).view!.budget.transactions.filter(
    (item) => item.kind === "card-payment" && !item.removed,
  );
  assert.equal(transactions.length, 6);
  const { received } = visaPayment(transactions, "uncertain-cash");
  assert.equal(received.providerId, "certain-card");
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("correcting an expense to a linked payment overrides its old category on later imports", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    {
      added: [
        { ...facts[0], amount: 10, date: "2026-10-12", name: "ONLINE PAYMENT" },
      ],
      next_cursor: "first",
    },
    {
      added: [
        {
          ...facts[0],
          transaction_id: "corrected-payee",
          amount: 20,
          name: "ONLINE PAYMENT",
        },
      ],
      next_cursor: "next",
    },
  ]);
  await h.setBook(
    execute(await h.book(), alice, {
      type: "transaction.upsert",
      id: "old-expense",
      transactionId: "old-expense",
      accountId: "cash",
      date: "2026-10-02",
      amount: -100,
      payee: "ONLINE PAYMENT",
      categoryId: "dining",
    }),
  );
  await syncBanks(h.db, alice);
  const first = (await h.state()).view!.budget.transactions.find(
    (item) => item.providerId === "checking-payment",
  )!;
  await h.api.budget.execute({
    command: {
      type: "transaction.upsert",
      id: "convert-to-payment",
      transactionId: first.id,
      revision: first.revision + 1,
      accountId: "cash",
      transferAccountId: "visa",
      date: first.date,
      amount: first.amount,
      payee: first.payee,
    },
    baseRevision: await h.revision(),
    clientId: "payment-conversion",
  });
  await syncBanks(h.db, alice);
  const next = (await h.state()).view!.budget.transactions.find(
    (item) => item.providerId === "corrected-payee",
  )!;
  assert.equal(next.kind, "card-payment");
  assert.equal(next.categoryId, undefined);
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("a card inflow is not linked to an unrelated bill payment of the same amount", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    {
      added: [{ ...facts[0], name: "MORTGAGE PAYMENT" }, facts[1]],
      next_cursor: "unrelated",
    },
  ]);
  await syncBanks(h.db, alice);
  assert.deepEqual(
    (await h.state()).view!.budget.transactions.filter(
      ({ providerId }) =>
        providerId === "checking-payment" || providerId === "visa-payment",
    ),
    [],
  );
  assert.equal((await bankInbox(h.db, alice)).length, 2);
});

void test("a payment-to-card bank description identifies the checking side", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    {
      added: [
        { ...facts[0], name: "Payment to Chase card ending in 7087" },
        facts[1],
      ],
      next_cursor: "card-description",
    },
  ]);
  await syncBanks(h.db, alice);
  const payments = (await h.state()).view!.budget.transactions;
  assert.equal(
    payments.filter((item) => item.kind === "card-payment").length,
    2,
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

// Bilt Housing charges rent to the card, then pulls it from checking under a
// descriptor that names the card company but never says "payment".
void test("a Bilt Housing pull from checking pays the card instead of charging rent twice", async () => {
  const h = await cardPaymentHarness([
    {
      added: [
        plaidTransaction({
          transaction_id: "bilt-rent",
          account_id: "provider-visa",
          amount: 2_723.91,
          name: "Bilt Housing Payment",
          date: "2026-11-02",
        }),
        plaidTransaction({
          transaction_id: "bilt-card-credit",
          account_id: "provider-visa",
          amount: -2_723.91,
          name: "Payment - Bilt Housing",
          date: "2026-11-02",
        }),
        plaidTransaction({
          transaction_id: "bilt-checking-pull",
          amount: 2_723.91,
          name: "BILT CARD HOUSING PPD ID: 1844372402",
          date: "2026-11-02",
        }),
      ],
      next_cursor: "bilt-housing",
    },
  ]);
  await syncBanks(h.db, alice);
  const payments = (await h.state()).view!.budget.transactions.filter(
    (item) => item.kind === "card-payment" && !item.removed,
  );
  assert.deepEqual(
    payments.map(({ accountId, amount, providerId }) => ({
      accountId,
      amount,
      providerId,
    })),
    [
      { accountId: "cash", amount: -272_391, providerId: "bilt-checking-pull" },
      { accountId: "visa", amount: 272_391, providerId: "bilt-card-credit" },
    ],
  );
  assert.deepEqual(
    (await bankInbox(h.db, alice)).map(({ payee, amount }) => ({
      payee,
      amount,
    })),
    [{ payee: "Bilt Housing Payment", amount: -272_391 }],
  );
});

void test("a pending Bilt Housing pull reads as the card's payment and pays it once it posts", async () => {
  const pendingPull =
    "ORIG CO NAME:BILT CARD CO ENTRY DESCR:HOUSING SEC:PPD ORIG ID:1844372402";
  const h = await cardPaymentHarness([
    {
      added: [
        plaidTransaction({
          transaction_id: "bilt-card-credit",
          account_id: "provider-visa",
          amount: -2_723.91,
          name: "Payment - Bilt Housing",
          date: "2026-11-02",
        }),
        plaidTransaction({
          transaction_id: "bilt-pending-pull",
          pending: true,
          amount: 2_723.91,
          name: pendingPull,
          date: "2026-11-02",
        }),
      ],
      next_cursor: "pull-pending",
    },
    {
      added: [
        plaidTransaction({
          transaction_id: "bilt-posted-pull",
          pending_transaction_id: "bilt-pending-pull",
          amount: 2_723.91,
          name: "BILT CARD HOUSING PPD ID: 1844372402",
          date: "2026-11-02",
        }),
      ],
      removed: [
        {
          transaction_id: "bilt-pending-pull",
          account_id: "provider-checking",
        },
      ],
      next_cursor: "pull-posted",
    },
  ]);
  await syncBanks(h.db, alice);
  const waiting = await h.state();
  assert.deepEqual(
    toShellData({ ...waiting, view: waiting.view! })
      .transactions.filter(({ source }) => source === "bank")
      .map(({ payee, categoryLabel, needsCategory, needsReview }) => ({
        payee,
        categoryLabel,
        needsCategory,
        needsReview,
      }))
      .sort((a, b) => a.payee.localeCompare(b.payee)),
    [
      {
        payee: pendingPull,
        categoryLabel: "Payments: Visa",
        needsCategory: false,
        needsReview: false,
      },
      {
        payee: "Payment - Bilt Housing",
        categoryLabel: "Payments: Visa",
        needsCategory: false,
        needsReview: false,
      },
    ],
  );
  await syncBanks(h.db, alice);
  assert.deepEqual(
    (await h.state())
      .view!.budget.transactions.filter(
        (item) => item.kind === "card-payment" && !item.removed,
      )
      .map(({ accountId, amount, providerId }) => ({
        accountId,
        amount,
        providerId,
      })),
    [
      { accountId: "cash", amount: -272_391, providerId: "bilt-posted-pull" },
      { accountId: "visa", amount: 272_391, providerId: "bilt-card-credit" },
    ],
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("a debit card purchase is not linked to an unrelated card payment of the same amount", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    {
      added: [{ ...facts[0], name: "DEBIT CARD PURCHASE WALMART" }, facts[1]],
      next_cursor: "debit-card",
    },
  ]);
  await syncBanks(h.db, alice);
  assert.deepEqual(
    (await h.state()).view!.budget.transactions.filter(
      ({ kind }) => kind === "card-payment",
    ),
    [],
  );
  assert.equal((await bankInbox(h.db, alice)).length, 2);
});

void test("a remembered expense category does not consume a card payment before its other bank leg arrives", async () => {
  const facts = cardPaymentFacts();
  const h = await cardPaymentHarness([
    { added: [facts[0]], next_cursor: "cash-side" },
    { added: [facts[1]], next_cursor: "both-sides" },
  ]);
  await h.setBook(
    execute(await h.book(), alice, {
      type: "transaction.upsert",
      id: "old-category",
      transactionId: "old-category",
      accountId: "cash",
      categoryId: "dining",
      amount: -100,
      date: "2026-10-02",
      payee: "CHASE CREDIT CARD AUTOPAY",
    }),
  );
  const before = (await h.state()).view!.budget.transactions;
  const expense = before.find((item) => item.id === "old-category");
  assert.ok(expense);
  await syncBanks(h.db, alice);
  const waiting = await h.state();
  assert.deepEqual(waiting.view!.budget.transactions, before);
  assert.deepEqual(
    waiting.imports.map((item) => item.logicalId),
    [`plaid:${h.connection.id}:checking-payment`],
  );
  await syncBanks(h.db, alice);
  const transactions = (await h.state()).view!.budget.transactions;
  assert.deepEqual(
    transactions.find((item) => item.id === "old-category"),
    expense,
  );
  const payments = transactions.filter((item) => item.kind === "card-payment");
  assert.equal(payments.length, 2);
  assert.equal(
    visaPayment(payments, "checking-payment").received.providerId,
    "visa-payment",
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("a saved full reimbursement is remembered on the next bank import without a category", async () => {
  const h = await linkedHarness();
  await h.setBook(
    execute(
      withPerson(
        withPerson(withPeople(await h.book()), alice, "Mom"),
        alice,
        "Anna",
      ),
      alice,
      {
        type: "transaction.upsert",
        id: "remember-mom",
        transactionId: "first",
        accountId: "cash",
        date: "2026-10-02",
        amount: -1_154,
        payee: "Trader Joe's",
        recordedAt: "2026-10-02T12:00:00Z",
        counterpartyShare: {
          accountId: personId("Mom"),
          amount: 1_154,
        },
      },
    ),
  );
  syncPages([
    { added: [groceryRun("for-mom", "2026-10-19")], next_cursor: "1" },
  ]);
  await syncBanks(h.db, alice);
  const transaction = (await h.state()).view!.budget.transactions.find(
    (item) => item.providerId === "for-mom",
  );
  assert.ok(
    transaction,
    "the imported purchase retains its remembered full share",
  );
  assert.equal(transaction.categoryId, undefined);
  assert.equal(transaction.counterpartyShare?.accountId, personId("Mom"));
  assert.equal(transaction.counterpartyShare?.amount, 4_210);
  assert.equal(transaction.reviewed, false);
});

void test("a purchase shared half is remembered as half of the next bank import, whatever its amount", async () => {
  const h = await linkedHarness();
  await h.setBook(
    execute(withPerson(withPeople(await h.book()), alice, "Mom"), alice, {
      type: "transaction.upsert",
      id: "half-with-mom",
      transactionId: "first",
      accountId: "cash",
      date: "2026-10-02",
      amount: -1_154,
      payee: "Trader Joe's",
      recordedAt: "2026-10-02T12:00:00Z",
      categoryId: "dining",
      counterpartyShare: { accountId: personId("Mom"), amount: 577 },
    }),
  );
  syncPages([
    { added: [groceryRun("bigger-run", "2026-10-19")], next_cursor: "1" },
  ]);
  await syncBanks(h.db, alice);
  const transaction = (await h.state()).view!.budget.transactions.find(
    (item) => item.providerId === "bigger-run",
  );
  assert.ok(transaction, "the remembered payee's import became a transaction");
  assert.equal(transaction.amount, -4_210);
  assert.equal(transaction.categoryId, "dining");
  assert.deepEqual(transaction.counterpartyShare, {
    accountId: personId("Mom"),
    amount: 2_105,
  });
  assert.equal(transaction.reviewed, false);
});

void test("a bank import already named Mom gets Mom's full reimbursement category", async () => {
  const h = await linkedHarness();
  await h.setBook(
    execute(
      withPerson(
        withPerson(withPeople(await h.book()), alice, "Mom"),
        alice,
        "Anna",
      ),
      alice,
      {
        type: "transaction.upsert",
        id: "known-mom",
        transactionId: "noodles-for-mom",
        accountId: "cash",
        date: "2026-10-02",
        amount: -1_000,
        payee: "Noodles Plus",
        recordedAt: "2026-10-02T12:00:00Z",
        counterpartyShare: {
          accountId: personId("Mom"),
          amount: 1_000,
        },
      },
    ),
  );
  syncPages([
    {
      added: [
        plaidTransaction({
          transaction_id: "first-mom-payee",
          name: "Mom",
          amount: 20,
        }),
        plaidTransaction({
          transaction_id: "moms-cafe",
          name: "Mom's Cafe",
          amount: 5,
        }),
      ],
      next_cursor: "mom",
    },
  ]);
  await syncBanks(h.db, alice);
  const transactions = (await h.state()).view!.budget.transactions.filter(
    ({ id, providerId }) =>
      id === "noodles-for-mom" || providerId === "first-mom-payee",
  );
  assert.equal(transactions.length, 2);
  const mom = transactions.find(
    (item) => item.providerId === "first-mom-payee",
  )!;
  assert.ok(mom);
  assert.equal(mom.categoryId, undefined);
  assert.deepEqual(mom.counterpartyShare, {
    accountId: personId("Mom"),
    amount: 2_000,
  });
  assert.deepEqual(
    (await bankInbox(h.db, alice)).map((item) => item.payee),
    ["Mom's Cafe"],
  );
});

void test("a deposit naming a person who owes you is recorded as their repayment", async () => {
  const h = await linkedHarness();
  let book = withPerson(withPeople(await h.book()), alice, "Mom");
  book = withPerson(book, alice, "Bob");
  for (const [transactionId, accountId] of [
    ["for-mom", personId("Mom")],
    ["for-bob", personId("Bob")],
  ] as const)
    book = execute(book, alice, {
      type: "transaction.upsert",
      id: transactionId,
      transactionId,
      accountId: "cash",
      date: "2026-10-02",
      amount: -1_154,
      payee: "Noodles Plus",
      recordedAt: "2026-10-02T12:00:00Z",
      counterpartyShare: { accountId, amount: 1_154 },
    });
  await h.setBook(book);
  syncPages([
    {
      added: [
        plaidTransaction({
          transaction_id: "zelle-from-mom",
          name: "Zelle payment from MOM",
          amount: -11.54,
        }),
      ],
      next_cursor: "repaid",
    },
  ]);
  assert.equal((await syncBanks(h.db, alice)).updated, 1);

  const view = (await h.state()).view!;
  const repayment = view.budget.transactions.find(
    (item) => item.providerId === "zelle-from-mom",
  );
  assert.equal(repayment?.linkedCounterpartyAccountId, personId("Mom"));
  assert.equal(repayment?.amount, 1_154);
  assert.equal(
    view.accounts.find((item) => item.id === personId("Mom"))!.balance,
    0,
  );
  assert.equal(
    view.accounts.find((item) => item.id === personId("Bob"))!.balance,
    1_154,
  );
});

void test("a bank update fills existing uncategorized Mom outflows and preserves explicit choices", async () => {
  const h = await linkedHarness();
  let book = withPerson(
    withPerson(withPeople(await h.book()), alice, "Mom"),
    alice,
    "Anna",
  );
  const commands: Command[] = [
    {
      type: "transaction.upsert",
      id: "known-mom",
      transactionId: "known-mom",
      accountId: "cash",
      date: "2026-10-02",
      amount: -1_000,
      payee: "Noodles",
      recordedAt: "2026-10-02T12:00:00Z",
      counterpartyShare: {
        accountId: personId("Mom"),
        amount: 1_000,
      },
    },
    {
      type: "transaction.upsert",
      id: "empty-mom",
      transactionId: "empty-mom",
      accountId: "cash",
      date: "2026-10-03",
      amount: -2_000,
      payee: "Mom",
    },
    {
      type: "transaction.upsert",
      id: "chosen-category",
      transactionId: "chosen-category",
      accountId: "cash",
      date: "2026-10-04",
      amount: -300,
      payee: "Mom",
      categoryId: "dining",
    },
    {
      type: "transaction.upsert",
      id: "chosen-person",
      transactionId: "chosen-person",
      accountId: "cash",
      date: "2026-10-05",
      amount: -400,
      payee: "Mom",
      recordedAt: "2026-10-05T12:00:00Z",
      counterpartyShare: {
        accountId: personId("Anna"),
        amount: 400,
      },
    },
    {
      type: "transaction.upsert",
      id: "incoming-mom",
      transactionId: "incoming-mom",
      accountId: "cash",
      date: "2026-10-06",
      amount: 600,
      payee: "Mom",
    },
  ];
  for (const command of commands) book = execute(book, alice, command);
  await h.setBook(book);
  const before = (await h.state()).view!;
  syncPages([{ next_cursor: "empty" }, { next_cursor: "empty" }]);
  await syncBanks(h.db, alice);
  const after = (await h.state()).view!;
  assert.deepEqual(
    after.budget.transactions.find((item) => item.id === "empty-mom")!
      .counterpartyShare,
    {
      accountId: personId("Mom"),
      amount: 2_000,
    },
  );
  for (const id of ["chosen-category", "chosen-person", "incoming-mom"])
    assert.deepEqual(
      after.budget.transactions.find((item) => item.id === id),
      before.budget.transactions.find((item) => item.id === id),
    );
  assert.equal(
    after.accounts.find((item) => item.id === "cash")!.balance,
    before.accounts.find((item) => item.id === "cash")!.balance,
  );
  assert.deepEqual(after.budget.assignments, before.budget.assignments);
  await h.sync();
  assert.deepEqual(
    (await h.state()).view!.budget.transactions,
    after.budget.transactions,
  );
});

void test("an import from a payee the user categorized arrives categorized and counted, still to review", async () => {
  const h = await linkedHarness();
  syncPages([
    { added: [groceryRun("first-run", "2026-10-12")], next_cursor: "1" },
    {
      added: [
        groceryRun("second-run", "2026-10-19"),
        plaidTransaction({ transaction_id: "deli", name: "Corner Deli" }),
      ],
      next_cursor: "2",
    },
  ]);
  await syncBanks(h.db, alice);
  const [first] = await bankInbox(h.db, alice);
  assert.equal(first?.payee, "Trader Joe's");
  await saveImport(h, first.logicalId, "dining");

  await syncBanks(h.db, alice);
  const view = (await h.state()).view!;
  const second = view.budget.transactions.find(
    (transaction) => transaction.providerId === "second-run",
  );
  assert.ok(second, "the remembered payee's import became a transaction");
  assert.equal(second.categoryId, "dining");
  assert.equal(second.amount, -4210);
  assert.equal(second.payee, "Trader Joe's");
  assert.equal(second.status, "posted");
  assert.equal(second.reviewed, false);
  assert.equal(
    view.categories.find((category) => category.id === "dining")!.activity,
    -8_420,
  );
  assert.deepEqual(
    (await bankInbox(h.db, alice)).map((item) => item.payee),
    ["Corner Deli"],
  );
});

void test("a remembered payee's import waits in the inbox when a hand-entered transaction may be the same purchase", async () => {
  const h = await linkedHarness();
  syncPages([
    { added: [groceryRun("first-run", "2026-10-02")], next_cursor: "1" },
    { added: [groceryRun("second-run", "2026-10-19")], next_cursor: "2" },
  ]);
  await syncBanks(h.db, alice);
  await saveImport(h, (await bankInbox(h.db, alice))[0]!.logicalId, "dining");
  // Entered by hand at the checkout, three days before the bank posts it.
  await h.setBook(
    execute(await h.book(), alice, {
      type: "transaction.upsert",
      id: "by-hand",
      transactionId: "by-hand",
      accountId: "cash",
      date: "2026-10-16",
      amount: -4210,
      payee: "Trader Joe's",
      status: "posted",
      categoryId: "dining",
    }),
  );
  await syncBanks(h.db, alice);
  assert.equal(
    (await h.state()).view!.budget.transactions.filter(
      (transaction) => transaction.kind === "purchase" && !transaction.removed,
    ).length,
    2,
  );
  assert.deepEqual(
    (await bankInbox(h.db, alice)).map((item) => [item.payee, item.date]),
    [["Trader Joe's", "2026-10-19"]],
  );
});

void test("a remembered pending import waits outside the register until posting, then counts once and still needs review", async () => {
  const h = await linkedHarness();
  syncPages([
    { added: [groceryRun("first-run", "2026-10-02")], next_cursor: "1" },
    {
      added: [groceryRun("pending-run", "2026-10-18", { pending: true })],
      next_cursor: "2",
    },
    {
      added: [
        groceryRun("posted-run", "2026-10-19", {
          pending_transaction_id: "pending-run",
        }),
      ],
      removed: [
        { transaction_id: "pending-run", account_id: "provider-checking" },
      ],
      next_cursor: "3",
    },
    {
      removed: [
        { transaction_id: "posted-run", account_id: "provider-checking" },
      ],
      next_cursor: "4",
    },
  ]);
  await syncBanks(h.db, alice);
  await saveImport(h, (await bankInbox(h.db, alice))[0]!.logicalId, "dining");
  const runs = (transactions: Transaction[]) =>
    transactions.filter(
      (transaction) =>
        !transaction.removed && transaction.payee === "Trader Joe's",
    );
  await syncBanks(h.db, alice);
  const state = await h.state();
  assert.deepEqual(
    runs(state.view!.budget.transactions).map((item) => [
      item.status,
      item.categoryId,
      item.reviewed,
    ]),
    [["posted", "dining", false]],
  );
  const pending = (await bankInbox(h.db, alice))[0]!;
  assert.equal(pending.pending, true);
  const staged = toShellData({ ...state, view: state.view! });
  assert.equal(staged.accounts.find(({ id }) => id === "cash")!.balance, 5_790);
  assert.equal(
    staged.transactions.find(({ source }) => source === "bank")!.needsReview,
    false,
  );
  await syncBanks(h.db, alice);
  const posted = (await h.state()).view!;
  assert.equal(posted.accounts.find(({ id }) => id === "cash")!.balance, 1_580);
  assert.deepEqual(
    runs(posted.budget.transactions).map(
      ({ providerId, status, date, categoryId, reviewed }) => [
        providerId,
        status,
        date,
        categoryId,
        reviewed,
      ],
    ),
    [
      ["first-run", "posted", "2026-10-02", "dining", false],
      ["posted-run", "posted", "2026-10-19", "dining", false],
    ],
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
  await syncBanks(h.db, alice);
  assert.deepEqual(
    runs((await h.state()).view!.budget.transactions).map(
      (item) => item.providerId,
    ),
    ["first-run"],
  );
  assert.deepEqual(await bankInbox(h.db, alice), []);
});

void test("pay remembered as Ready to Assign arrives there, and money going out to the same payee waits for a category", async () => {
  const h = await linkedHarness();
  const payroll = (id: string, date: string, amount: number) =>
    plaidTransaction({
      transaction_id: id,
      date,
      amount,
      name: "ACME CORP PAYROLL",
      merchant_name: "Acme Payroll",
    });
  syncPages([
    { added: [payroll("october-1", "2026-10-01", -3000)], next_cursor: "1" },
    {
      added: [
        payroll("october-15", "2026-10-15", -3000),
        payroll("clawback", "2026-10-16", 40),
      ],
      next_cursor: "2",
    },
  ]);
  await syncBanks(h.db, alice);
  await saveImport(h, (await bankInbox(h.db, alice))[0]!.logicalId);
  await syncBanks(h.db, alice);
  const pay = (await h.state()).view!.budget.transactions.find(
    (transaction) => transaction.providerId === "october-15",
  );
  assert.equal(pay?.kind, "income");
  assert.equal(pay.categoryId, undefined);
  assert.equal(pay.reviewed, false);
  assert.deepEqual(
    (await bankInbox(h.db, alice)).map((item) => [item.payee, item.amount]),
    [["Acme Payroll", -4000]],
  );
});

void test("ambiguous Link identities ask for review instead of proposing either stored account", async () => {
  const h = await harness();
  const stored = {
    name: "Gold Card",
    officialName: null,
    mask: "1234",
    type: "credit",
    subtype: "credit card",
    currentBalance: 50,
    availableBalance: null,
    currency: "USD",
  };
  await h.setImports({
    institutionId: "ins-amex",
    institutionName: "American Express",
    accounts: [
      { ...stored, accountId: "old-one" },
      { ...stored, accountId: "old-two" },
    ],
  });
  const fetcher = mock.method(globalThis, "fetch", async () => {
    throw new Error("No exchange before review");
  });
  await assert.rejects(
    h.api.budget.plaidExchange({
      publicToken: "public-token",
      metadata: {
        institution: { institution_id: "ins-amex" },
        accounts: [
          {
            id: "new-id",
            name: "Gold Card",
            mask: "1234",
            type: "credit",
            subtype: "credit card",
          },
        ],
      },
    }),
    /couldn’t tell.*already connected/i,
  );
  assert.equal(fetcher.mock.callCount(), 0);
  assert.equal((await h.state()).connections.length, 1);
});

void test("missing Link masks report an unknown comparison before token exchange", async () => {
  const h = await linkedHarness();
  mock.method(globalThis, "fetch", async () =>
    Response.json(accountsResponse()),
  );
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  mock.restoreAll();
  const fetcher = mock.method(globalThis, "fetch", async () => {
    throw new Error("No exchange before review");
  });
  await assert.rejects(
    h.api.budget.plaidExchange({
      publicToken: "public-token",
      metadata: {
        institution: { institution_id: "ins-chase" },
        accounts: [
          {
            id: "new-id",
            name: "Chase checking",
            mask: null,
            type: "depository",
            subtype: "checking",
          },
        ],
      },
    }),
    /couldn’t tell.*details.*incomplete/i,
  );
  assert.equal(fetcher.mock.callCount(), 0);
});

// The provider event audit trail (spec #139): what an operator can query
// about one connection's exchanges with Plaid.
const providerEvents = async (connectionId: string) =>
  (await db.bankProviderEvent.findMany({ where: { connectionId } })).sort(
    (left, right) => left.method.localeCompare(right.method),
  );

void test("one account update records a provider event for each Plaid request with its request id", async () => {
  const h = await harness();
  mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    if (requestUrl(url).pathname === "/item/get")
      return Response.json({ item: { error: null }, request_id: "req-item-1" });
    if (requestUrl(url).pathname === "/transactions/sync")
      return Response.json({
        added: [],
        modified: [],
        removed: [],
        next_cursor: "next",
        has_more: false,
        accounts: accountsResponse().accounts,
        transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
        request_id: "req-sync-1",
      });
    return Response.json({
      ...accountsResponse(),
      request_id: "req-accounts-1",
    });
  });
  await syncBanks(h.db, alice);
  const events = await providerEvents(h.connection.id);
  assert.deepEqual(
    events.map(({ kind, method, requestId, errorCode, clerkUserId }) => ({
      kind,
      method,
      requestId,
      errorCode,
      clerkUserId,
    })),
    [
      {
        kind: "request",
        method: "/accounts/get",
        requestId: "req-accounts-1",
        errorCode: null,
        clerkUserId: alice,
      },
      {
        kind: "request",
        method: "/item/get",
        requestId: "req-item-1",
        errorCode: null,
        clerkUserId: alice,
      },
      {
        kind: "request",
        method: "/transactions/sync",
        requestId: "req-sync-1",
        errorCode: null,
        clerkUserId: alice,
      },
    ],
  );
  assert.ok(
    events.every((event) => event.durationMs !== null && event.durationMs >= 0),
  );
});

void test("a failed account update stores an error naming the Plaid request id and records the failure", async () => {
  const h = await harness();
  mock.method(globalThis, "fetch", async () =>
    Response.json(
      {
        error_code: "INSTITUTION_DOWN",
        error_message: "private provider details",
        request_id: "req-down-7",
      },
      { status: 503 },
    ),
  );
  assert.deepEqual(
    (await syncBanks(h.db, alice)).outcomes.map((outcome) => outcome.kind),
    ["failed"],
  );
  const details = await h.details();
  assert.match(details.error!, /Plaid request id: req-down-7/);
  assert.ok(!details.error!.includes("private provider details"));
  assert.deepEqual(
    (await providerEvents(h.connection.id)).map(
      ({ method, requestId, errorCode }) => ({ method, requestId, errorCode }),
    ),
    [
      {
        method: "/item/get",
        requestId: "req-down-7",
        errorCode: "INSTITUTION_DOWN",
      },
    ],
  );
});

void test("completing Link records a success event with the institution and account count", async () => {
  const h = await harness();
  mock.method(globalThis, "fetch", async (url: string | URL | Request) =>
    requestUrl(url).pathname === "/item/public_token/exchange"
      ? Response.json({
          access_token: "new-private-token",
          item_id: h.connection.itemId,
          request_id: "req-exchange-1",
        })
      : Response.json({ ...accountsResponse(), request_id: "req-accounts-2" }),
  );
  await exchangeBankToken(h.db, alice, "public-token", linkMetadata());
  const links = await db.bankProviderEvent.findMany({
    where: { clerkUserId: alice, kind: "link" },
  });
  assert.deepEqual(
    links.map(({ method, connectionId, errorCode, detail }) => ({
      method,
      connectionId,
      errorCode,
      detail,
    })),
    [
      {
        method: "success",
        connectionId: h.connection.id,
        errorCode: null,
        detail: { institutionId: "ins-chase", accountCount: 1 },
      },
    ],
  );
});

void test("leaving Link early records an exit event with Plaid's error code and request id", async () => {
  const h = await harness();
  await h.api.budget.plaidLinkExit({
    connectionId: h.connection.id,
    institutionId: "ins-chase",
    errorCode: "INVALID_CREDENTIALS",
    requestId: "req-link-exit-1",
  });
  const links = await db.bankProviderEvent.findMany({
    where: { clerkUserId: alice, kind: "link" },
  });
  assert.deepEqual(
    links.map(({ method, connectionId, errorCode, requestId, detail }) => ({
      method,
      connectionId,
      errorCode,
      requestId,
      detail,
    })),
    [
      {
        method: "exit",
        connectionId: h.connection.id,
        errorCode: "INVALID_CREDENTIALS",
        requestId: "req-link-exit-1",
        detail: { institutionId: "ins-chase", accountCount: null },
      },
    ],
  );
});

void test("completing an update-mode Link records a success event against the reconnected bank", async () => {
  const h = await harness();
  mock.method(globalThis, "fetch", async () =>
    Response.json({ ...accountsResponse(), request_id: "req-accounts-3" }),
  );
  await reconnectBank(h.db, alice, h.connection.id, linkMetadata());
  const links = await db.bankProviderEvent.findMany({
    where: { clerkUserId: alice, kind: "link" },
  });
  assert.deepEqual(
    links.map(({ method, connectionId, detail }) => ({
      method,
      connectionId,
      detail,
    })),
    [
      {
        method: "success",
        connectionId: h.connection.id,
        detail: { institutionId: "ins-chase", accountCount: 1 },
      },
    ],
  );
});

void test("a received webhook is recorded with its type, code, and verification result", async (t) => {
  const h = await harness();
  const verification = `invalid_signature:${randomUUID()}`;
  const anonymousReceipt = {
    detail: { path: ["verification"], equals: verification },
  };
  t.after(() => db.bankProviderEvent.deleteMany({ where: anonymousReceipt }));
  await recordBankWebhookReceipt(db, {
    connectionId: h.connection.id,
    userId: alice,
    webhookType: "ITEM",
    webhookCode: "ERROR",
    verification: "verified",
    errorCode: "ITEM_LOGIN_REQUIRED",
  });
  await recordBankWebhookReceipt(db, {
    webhookType: null,
    webhookCode: null,
    verification,
  });
  const receipts = (
    await db.bankProviderEvent.findMany({
      where: {
        kind: "webhook",
        OR: [{ connectionId: h.connection.id }, anonymousReceipt],
      },
    })
  )
    .map(({ method, connectionId, clerkUserId, errorCode, detail }) => ({
      method,
      connectionId,
      clerkUserId,
      errorCode,
      detail,
    }))
    .sort((left, right) => left.method.localeCompare(right.method));
  assert.deepEqual(receipts, [
    {
      method: "ITEM/ERROR",
      connectionId: h.connection.id,
      clerkUserId: alice,
      errorCode: "ITEM_LOGIN_REQUIRED",
      detail: {
        webhookType: "ITEM",
        webhookCode: "ERROR",
        verification: "verified",
      },
    },
    {
      method: "unverified",
      connectionId: null,
      clerkUserId: null,
      errorCode: null,
      detail: {
        webhookType: null,
        webhookCode: null,
        verification,
      },
    },
  ]);
});

const newChecking = () => ({
  id: "new-checking",
  name: "Chase checking",
  mask: "1234",
  type: "depository",
  subtype: "checking",
});

void test("Link review reports all connected accounts with masks without receiving or exchanging a token", async () => {
  const h = await linkedHarness();
  await h.setImports({
    institutionId: "ins-chase",
    institutionName: "Chase",
    accounts: [storedChecking("Chase checking")],
  });
  const fetcher = mock.method(globalThis, "fetch", async () => {
    throw new Error("Review must not call Plaid");
  });
  const metadata = {
    institution: { institution_id: "ins-chase" },
    accounts: [newChecking()],
  };
  const review = await h.api.budget.plaidLinkReview({ metadata });
  assert.equal(review.verdict, "all");
  assert.equal(review.mayDisconnectExisting, true);
  assert.deepEqual(review.connections, [
    {
      id: h.connection.id,
      institutionName: "Chase",
      accounts: [
        {
          accountId: "provider-checking",
          name: "Chase checking",
          mask: "1234",
        },
      ],
    },
  ]);
  assert.match(review.reviewId, /^[a-f0-9]{64}$/);
  assert.equal(fetcher.mock.callCount(), 0);
});

void test("a reviewed partial duplicate exchanges only after Connect anyway", async () => {
  const h = await linkedHarness();
  await h.setImports({
    institutionId: "ins-chase",
    institutionName: "Chase",
    accounts: [storedChecking("Chase checking")],
  });
  const metadata = {
    institution: { institution_id: "ins-chase" },
    accounts: [
      newChecking(),
      {
        id: "new-savings",
        name: "Chase savings",
        mask: "9876",
        type: "depository",
        subtype: "savings",
      },
    ],
  };
  const requests: string[] = [];
  mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    const path = requestUrl(url).pathname;
    requests.push(path);
    return path === "/item/public_token/exchange"
      ? Response.json({
          access_token: "second-access-token",
          item_id: `second-login-${run}`,
        })
      : Response.json(accountsResponse());
  });
  const review = await h.api.budget.plaidLinkReview({ metadata });
  assert.equal(review.verdict, "some");
  const otherReview = await h.api.budget.plaidLinkReview({
    metadata: { ...metadata, accounts: [newChecking()] },
    recordCompletion: false,
  });
  const exchange = (reviewId: string) =>
    h.api.budget.plaidExchange({
      publicToken: "held-public-token",
      metadata,
      reviewId,
    });
  await assert.rejects(exchange(otherReview.reviewId), {
    code: "CONFLICT",
    message: /Review the connection again/,
  });
  assert.deepEqual(requests, []);
  const result = await exchange(review.reviewId);
  assert.ok(result.id);
  assert.equal((await h.state()).connections.length, 2);
  assert.equal(
    requests.filter((path) => path === "/item/public_token/exchange").length,
    1,
  );
});

void test("Link reviews preserve unknown and no-match outcomes and audit a completion even when no token is exchanged", async () => {
  const h = await linkedHarness();
  const account = storedChecking("Checking");
  await h.setImports({
    institutionId: "ins-chase",
    institutionName: "Chase",
    accounts: [account],
  });
  const metadata = {
    institution: { institution_id: "ins-chase" },
    accounts: [
      {
        id: "new-checking",
        name: "Checking",
        mask: null as string | null,
        type: "depository",
        subtype: "checking",
      },
    ],
  };
  const fetcher = mock.method(globalThis, "fetch", async () => {
    throw new Error("Review does not exchange tokens");
  });
  assert.equal(
    (await h.api.budget.plaidLinkReview({ metadata })).verdict,
    "unknown",
  );
  const other = await db.bankConnection.create({
    data: {
      clerkUserId: alice,
      itemId: `ambiguous-${run}`,
      encryptedToken: encryptBankToken("other-token", alice),
      accountMappings: {},
      imports: {
        institutionId: "ins-chase",
        institutionName: "Chase",
        accounts: [{ ...account, accountId: "other-checking" }],
      },
    },
  });
  metadata.accounts[0]!.mask = "1234";
  const ambiguous = await h.api.budget.plaidLinkReview({ metadata });
  assert.equal(ambiguous.verdict, "unknown");
  assert.equal(ambiguous.connections.length, 2);
  const fresh = await h.api.budget.plaidLinkReview({
    metadata: { ...metadata, institution: { institution_id: "ins-new-bank" } },
  });
  assert.equal(fresh.verdict, "none");
  assert.deepEqual(fresh.connections, []);
  assert.equal(fetcher.mock.callCount(), 0);
  const events = await db.bankProviderEvent.findMany({
    where: { clerkUserId: alice, kind: "link", method: "success" },
  });
  assert.deepEqual(
    events
      .map((event) => event.detail)
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    [
      { institutionId: "ins-chase", accountCount: 1 },
      { institutionId: "ins-chase", accountCount: 1 },
      { institutionId: "ins-new-bank", accountCount: 1 },
    ],
  );
  const audit = JSON.stringify(events);
  for (const token of [
    "other-token",
    other.encryptedToken,
    "private-access-token",
    h.connection.encryptedToken,
  ])
    assert.ok(!audit.includes(token), "Link audit leaked a bank credential");
});

void test("a revoked Item does not block Link again as an all-connected duplicate", async () => {
  const h = await linkedHarness();
  await h.setImports({
    institutionId: "ins-chase",
    institutionName: "Chase",
    accounts: [storedChecking("Checking")],
  });
  await db.bankConnection.update({
    where: { id: h.connection.id },
    data: { status: "revoked" },
  });
  const fetcher = mock.method(globalThis, "fetch", async () => {
    throw new Error("Review must not call Plaid");
  });
  const result = await h.api.budget.plaidLinkReview({
    metadata: {
      institution: { institution_id: "ins-chase" },
      accounts: [
        {
          id: "replacement-checking",
          name: "Checking",
          mask: "1234",
          type: "depository",
          subtype: "checking",
        },
      ],
    },
  });
  assert.equal(result.verdict, "none");
  assert.deepEqual(result.connections, []);
  assert.equal(fetcher.mock.callCount(), 0);
});

void test("row-backed provider accounts show the same linked accounts and inbox as legacy JSON", async () => {
  const h = await linkedHarness();
  const records = importRecords(
    h.connection.id,
    importFact("row-reader-purchase"),
  );
  const account = {
    accountId: "provider-checking",
    persistentAccountId: "persistent-checking",
    name: "Checking",
    officialName: "Everyday Checking",
    mask: "1234",
    type: "depository",
    subtype: "checking",
    currentBalance: 100,
    availableBalance: 95,
    currency: "USD",
  };
  const details = {
    institutionId: "ins-chase",
    institutionName: "Chase",
    transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
    accounts: [account],
    synchronizedAccountIds: [account.accountId],
  };
  await h.setImports({ ...details, records });
  const migrated = await h.state();
  const connection = migrated.connections[0]!;
  assert.deepEqual(connection.accounts, [account]);
  assert.deepEqual(connection.synchronizedAccountIds, ["provider-checking"]);
  assert.equal(connection.transactionStatus, "HISTORICAL_UPDATE_COMPLETE");
  assert.deepEqual(connection.accountMappings, {
    "provider-checking": { accountId: "cash", startDate: "2026-10-01" },
  });
  assert.deepEqual(
    migrated.imports.map((item) => [
      item.logicalId,
      item.accountId,
      item.amount,
      item.payee,
    ]),
    [
      [
        `plaid:${h.connection.id}:row-reader-purchase`,
        "cash",
        -2000,
        "Coffee shop",
      ],
    ],
  );
  await db.bankAccount.update({
    where: {
      connectionId_providerAccountId: {
        connectionId: h.connection.id,
        providerAccountId: account.accountId,
      },
    },
    data: { balancesAsOf: new Date("2026-10-25T12:00:00Z") },
  });
  await db.bankConnection.update({
    where: { id: h.connection.id },
    data: {
      imports: { ...details, accounts: [], synchronizedAccountIds: [] },
      accountMappings: {},
    },
  });
  const rows = await h.state();
  assert.deepEqual(rows.connections, migrated.connections);
  assert.deepEqual(rows.imports, migrated.imports);
  assert.deepEqual(rows.view, migrated.view);
});

async function withHealthySibling(h: Harness) {
  const account = {
    ...storedChecking("Healthy checking"),
    accountId: "healthy-checking",
  };
  const sibling = await db.bankConnection.create({
    data: {
      clerkUserId: alice,
      itemId: randomUUID(),
      encryptedToken: encryptBankToken("healthy-token", alice),
      imports: { accounts: [account] },
    },
  });
  return async () => {
    const result = await h.state();
    assert.equal(result.status, "ready");
    const damaged = result.connections.find(
      ({ id }) => id === h.connection.id,
    )!;
    const healthy = result.connections.find(({ id }) => id === sibling.id)!;
    assert.match(damaged.error!, /under maintenance/);
    assert.deepEqual(damaged.accounts, []);
    assert.equal(healthy.error, null);
    assert.deepEqual(healthy.accounts, [account]);
    return result;
  };
}

void test("an unreadable provider account puts only its connection under maintenance", async () => {
  const h = await linkedHarness();
  const checkIsolation = await withHealthySibling(h);
  await db.bankAccount.create({
    data: {
      connectionId: h.connection.id,
      providerAccountId: "provider-checking",
      name: "Checking",
      type: "depository",
      status: "not-a-readable-state",
    },
  });
  const result = await checkIsolation();
  assert.equal(
    result.view.budget.accounts.some((account) => account.id === "cash"),
    true,
  );
  await db.bankAccount.updateMany({
    where: { connectionId: h.connection.id },
    data: { status: "shared", name: "x".repeat(1025) },
  });
  await checkIsolation();
});

void test("imports follow retired provider chains across connections while preserving their original opening boundary", async () => {
  const h = await linkedHarness();
  const before = await h.state();
  const opening = importRecords(
    h.connection.id,
    importFact("opening-purchase"),
  );
  const records = applyTransactionSync(
    opening,
    {
      added: [
        importFact("retired-id-purchase"),
        { ...importFact("before-original-start"), date: "2026-10-01" },
      ],
      modified: [],
      removed: [],
    },
    h.connection.id,
  ).records;
  await h.setImports({ records });
  await h.setMappings({});
  const workspaceId = (await readHouseholdRevision(db, alice))!.workspaceId;
  const sourceLink = {
    startDate: "2026-10-10",
    openingSnapshot: openingSnapshot(opening, "provider-checking"),
    unlinkedAt: new Date(),
  };
  const source = await db.bankAccount.update({
    where: {
      connectionId_providerAccountId: {
        connectionId: h.connection.id,
        providerAccountId: "provider-checking",
      },
    },
    data: {
      status: "retired",
      link: { update: sourceLink },
    },
  });
  const intermediateConnection = await db.bankConnection.create({
    data: {
      clerkUserId: alice,
      itemId: `intermediate-${randomUUID()}`,
      encryptedToken: "",
      imports: {},
      accountMappings: {},
    },
  });
  const replacementConnection = await db.bankConnection.create({
    data: {
      clerkUserId: alice,
      itemId: `replacement-${randomUUID()}`,
      encryptedToken: "",
      imports: {},
      accountMappings: {},
    },
  });
  const replacement = await db.bankAccount.create({
    data: {
      connectionId: replacementConnection.id,
      providerAccountId: "provider-replacement",
      name: "Checking",
      type: "depository",
      subtype: "checking",
      mask: "1234",
      currency: "USD",
      currentBalance: 100,
      historyComplete: true,
      link: {
        create: {
          workspaceId,
          userId: alice,
          accountId: "cash",
          startDate: "2026-10-25",
        },
      },
    },
  });
  const intermediate = await db.bankAccount.create({
    data: {
      connectionId: intermediateConnection.id,
      providerAccountId: "provider-intermediate",
      name: "Checking",
      type: "depository",
      status: "retired",
      supersededById: replacement.id,
      link: {
        create: {
          workspaceId,
          userId: alice,
          accountId: "cash",
          startDate: "2026-10-22",
          unlinkedAt: new Date(),
        },
      },
    },
  });
  await db.bankAccount.update({
    where: { id: source.id },
    data: { supersededById: intermediate.id },
  });
  const result = await h.state();
  assert.equal(
    result.connections.find((connection) => connection.id === h.connection.id)!
      .error,
    "Reconnect your bank",
  );
  assert.deepEqual(result.view, before.view);
  assert.equal(result.imports.length, 1);
  assert.equal(
    result.imports[0]?.logicalId,
    `plaid:${h.connection.id}:retired-id-purchase`,
  );
  assert.equal(result.imports[0]?.accountId, "cash");
  assert.equal(result.imports[0]?.providerAccountId, "provider-checking");
  assert.deepEqual(
    Object.keys(
      result.connections.find(
        (connection) => connection.id === replacementConnection.id,
      )!.accountMappings,
    ),
    ["provider-replacement"],
  );
  assert.deepEqual(await bankInbox(db, alice), result.imports);
  await assert.rejects(
    h.api.budget.execute({
      baseRevision: result.revision,
      clientId: "reader-test",
      command: {
        type: "account.reconcile",
        id: randomUUID(),
        accountId: "cash",
        date: "2026-10-25",
        balance: 10000,
      },
    }),
    /review/i,
  );
  const item = result.imports[0];
  await h.api.budget.resolveImport({
    connectionId: item.connectionId,
    logicalId: item.logicalId,
    expectedFingerprint: item.fingerprint,
    expectedRevision: result.revision,
    ignore: false,
    command: {
      type: "transaction.upsert",
      id: randomUUID(),
      transactionId: "retired-id-recorded",
      accountId: "cash",
      date: item.date,
      amount: item.amount,
      payee: item.payee,
      categoryId: "dining",
      status: "posted",
    },
  });
  const confirmed = await h.state();
  assert.equal(confirmed.status, "ready");
  assert.equal(
    confirmed.view.budget.transactions.find(
      (item) => item.id === "retired-id-recorded",
    )?.accountId,
    "cash",
  );
});

void test("a provider link owned by another budget is refused by the connection reader", async () => {
  const h = await linkedHarness();
  await db.bankAccount.create({
    data: {
      connectionId: h.connection.id,
      providerAccountId: "provider-checking",
      name: "Checking",
      type: "depository",
      link: {
        create: {
          workspaceId: (await readHouseholdRevision(db, alice))!.workspaceId,
          userId: bob,
          accountId: "cash",
          startDate: "2026-10-01",
        },
      },
    },
  });
  const result = await h.state();
  assert.equal(result.status, "ready");
  assert.match(result.connections[0]!.error!, /under maintenance/);
  assert.deepEqual(result.connections[0]!.accountMappings, {});
});

void test("broken provider supersession raises an alert and isolates the connection", async () => {
  const h = await linkedHarness();
  const checkIsolation = await withHealthySibling(h);
  const row = await db.bankAccount.create({
    data: {
      connectionId: h.connection.id,
      providerAccountId: "provider-checking",
      name: "Checking",
      type: "depository",
      status: "retired",
    },
  });
  await db.bankAccount.update({
    where: { id: row.id },
    data: { supersededById: row.id },
  });
  const alerts: string[] = [];
  mock.method(console, "error", (message: string) => {
    alerts.push(message);
  });
  await checkIsolation();
  assert.ok(
    alerts.some(
      (message) =>
        message.includes("stored-data-unreadable") &&
        message.includes(h.connection.id),
    ),
  );

  const other = await db.bankConnection.create({
    data: {
      clerkUserId: bob,
      itemId: `other-${randomUUID()}`,
      encryptedToken: "",
      imports: {},
      accountMappings: {},
    },
  });
  const outside = await db.bankAccount.create({
    data: {
      connectionId: other.id,
      providerAccountId: "provider-other",
      name: "Other",
      type: "depository",
    },
  });
  await db.bankAccount.update({
    where: { id: row.id },
    data: { supersededById: outside.id },
  });
  alerts.length = 0;
  await checkIsolation();
  assert.ok(
    alerts.some(
      (message) =>
        message.includes("stored-data-unreadable") &&
        message.includes(h.connection.id),
    ),
  );
});

void test("first bank read copies legacy links once even when their cached identity is missing", async () => {
  const h = await linkedHarness();
  const snapshot = { postedImportIds: ["old-import"], fingerprints: {} };
  await h.setMappings({
    "provider-checking": {
      accountId: "cash",
      startDate: "2026-09-18",
      openingSnapshot: snapshot,
    },
  });
  const before = await h.book();
  await h.state();
  const rows = await db.bankAccount.findMany({
    where: { connectionId: h.connection.id },
    include: { link: true },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.providerAccountId, "provider-checking");
  assert.equal(rows[0]!.status, "unavailable");
  assert.equal(rows[0]!.persistentAccountId, null);
  assert.equal(rows[0]!.mask, null);
  assert.equal(rows[0]!.link!.accountId, "cash");
  assert.equal(rows[0]!.link!.startDate, "2026-09-18");
  assert.deepEqual(rows[0]!.link!.openingSnapshot, snapshot);
  await h.state();
  assert.deepEqual(
    await db.bankAccount.findMany({
      where: { connectionId: h.connection.id },
      include: { link: true },
    }),
    rows,
  );
  assert.deepEqual(await h.book(), before);
});

function assertNoAccountLists(imports: unknown) {
  assert.ok(imports && typeof imports === "object" && !Array.isArray(imports));
  assert.equal(Object.hasOwn(imports, "accounts"), false);
  assert.equal(Object.hasOwn(imports, "synchronizedAccountIds"), false);
}

void test("reconnect writes provider rows and preserves a revoked account omitted by Plaid", async () => {
  const h = await linkedHarness();
  await h.state();
  await db.bankAccount.updateMany({
    where: { connectionId: h.connection.id },
    data: { status: "revoked" },
  });
  const legacy = await h.saved();
  mockPlaid(async () =>
    Response.json({
      ...accountsResponse(),
      accounts: [
        { ...accountsResponse().accounts[0]!, account_id: "second-account" },
      ],
    }),
  );
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  const rows = await db.bankAccount.findMany({
    where: { connectionId: h.connection.id },
    orderBy: { providerAccountId: "asc" },
  });
  assert.deepEqual(
    rows.map((row) => [row.providerAccountId, row.status]),
    [
      ["provider-checking", "revoked"],
      ["second-account", "shared"],
    ],
  );
  const saved = await h.saved();
  assert.deepEqual(saved.accountMappings, legacy.accountMappings);
  assertNoAccountLists(saved.imports);
  mock.restoreAll();
  mockPlaid(async () => Response.json(accountsResponse()));
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  assert.equal(
    (
      await db.bankAccount.findUniqueOrThrow({
        where: {
          connectionId_providerAccountId: {
            connectionId: h.connection.id,
            providerAccountId: "provider-checking",
          },
        },
      })
    ).status,
    "shared",
  );
});

async function liveFeeds() {
  const links = await db.bankAccountLink.findMany({
    where: { userId: alice, unlinkedAt: null },
    include: { bankAccount: true },
  });
  return links
    .map(
      ({ bankAccount, accountId }) =>
        [
          bankAccount.connectionId,
          bankAccount.providerAccountId,
          accountId,
        ] as const,
    )
    .sort();
}

void test("five Amex cards survive subset consent and explicit recovery of four changed ids", async (t) => {
  pinSetupDay(t);
  const h = await harness();
  await db.bankConnection.delete({ where: { id: h.connection.id } });
  let phase: "all" | "subset" | "reshared" = "all";
  const response = () => ({
    item: { institution_id: "ins-amex", institution_name: "Amex" },
    accounts: Array.from(
      { length: phase === "subset" ? 1 : 5 },
      (_, index) => ({
        account_id:
          phase === "reshared" && index ? `new-${index}` : `card-${index}`,
        name: `Amex card ${index}`,
        official_name: null,
        mask: `100${index}`,
        type: "credit",
        subtype: "credit card",
        balances: {
          current: 10,
          available: null,
          iso_currency_code: "USD",
          unofficial_currency_code: null,
        },
      }),
    ),
  });
  mockPlaid(async (url) => {
    switch (requestUrl(url).pathname) {
      case "/item/public_token/exchange":
        return Response.json({
          access_token: "amex-access",
          item_id: `amex-${run}`,
        });
      case "/transactions/sync":
        return Response.json({
          ...response(),
          added: [],
          modified: [],
          removed: [],
          next_cursor: phase,
          has_more: false,
          transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
        });
      case "/accounts/get":
        return Response.json(response());
      default:
        throw new Error("Unexpected Plaid request");
    }
  });
  const linked = await h.api.budget.plaidExchange({
    publicToken: "public-amex",
    metadata: {
      institution: { institution_id: "ins-amex" },
      accounts: response().accounts.map((account) => ({
        id: account.account_id,
        name: account.name,
        mask: account.mask,
      })),
    },
  });
  assert.equal(
    await db.bankAccount.count({ where: { connectionId: linked.id } }),
    5,
  );
  await h.api.budget.sync();
  await h.api.budget.setupBankAccounts({
    connectionId: linked.id,
    operationId: randomUUID(),
    expectedRevision: await h.revision(),
    accounts: response().accounts.map((account) => ({
      providerAccountId: account.account_id,
      name: account.name,
      expectedBalance: 10,
    })),
  });
  const original = (await h.state()).view!.budget.accounts.filter(
    (account) => account.kind === "credit",
  );
  assert.equal(original.length, 5);
  const originalLinks = new Map(
    (await liveFeeds()).map(([, providerId, accountId]) => [
      providerId,
      accountId,
    ]),
  );
  let book = await h.book();
  for (const account of original)
    book = execute(book, alice, {
      type: "account.reconcile",
      id: randomUUID(),
      accountId: account.id,
      date: "2026-10-31",
      balance: -1000,
    });
  await h.setBook(book);
  const before = (await h.state()).view!.budget;
  phase = "subset";
  await h.api.budget.plaidReconnect({ connectionId: linked.id });
  assert.equal((await h.state()).connections[0]!.accounts.length, 5);
  assert.equal(
    await db.bankAccount.count({
      where: { connectionId: linked.id, status: "unavailable" },
    }),
    4,
  );
  phase = "reshared";
  await h.api.budget.plaidReconnect({ connectionId: linked.id });
  await h.api.budget.sync();
  const accounts = response()
    .accounts.slice(1)
    .map((account, index) => ({
      providerAccountId: account.account_id,
      name: account.name,
      expectedBalance: 10,
      existingAccountId: originalLinks.get(`card-${index + 1}`)!,
    }));
  await h.api.budget.setupBankAccounts({
    connectionId: linked.id,
    operationId: randomUUID(),
    expectedRevision: await h.revision(),
    accounts,
  });
  const after = (await h.state()).view!.budget;
  assert.deepEqual(after.accounts, before.accounts);
  assert.deepEqual(after.transactions, before.transactions);
  assert.deepEqual(await liveFeeds(), [
    [linked.id, "card-0", originalLinks.get("card-0")],
    ...accounts.map(({ providerAccountId, existingAccountId }) => [
      linked.id,
      providerAccountId,
      existingAccountId,
    ]),
  ]);
  const retired = await db.bankAccount.findMany({
    where: { connectionId: linked.id, status: "retired" },
    include: { supersededBy: true },
    orderBy: { providerAccountId: "asc" },
  });
  assert.deepEqual(
    retired.map(({ providerAccountId, supersededBy }) => [
      providerAccountId,
      supersededBy?.providerAccountId,
    ]),
    [
      ["card-1", "new-1"],
      ["card-2", "new-2"],
      ["card-3", "new-3"],
      ["card-4", "new-4"],
    ],
  );
  const saved = await db.bankConnection.findUniqueOrThrow({
    where: { id: linked.id },
  });
  assertNoAccountLists(saved.imports);
});

void test("superseded ids keep their old inbox through a chain and cannot become live again", async () => {
  const h = await linkedHarness();
  const [record] = importRecords(
    h.connection.id,
    importFact("old-id-purchase"),
  );
  assert.ok(record);
  await h.setImports({
    institutionId: "ins-chase",
    institutionName: "Chase",
    records: [record],
    accounts: [
      {
        accountId: "provider-checking",
        persistentAccountId: "stable-checking",
        name: "Chase checking",
        officialName: null,
        mask: "1234",
        type: "depository",
        subtype: "checking",
        currentBalance: 100,
        availableBalance: null,
        currency: "USD",
      },
    ],
  });
  await h.state();
  const before = await bankInbox(db, alice);
  assert.equal(before.length, 1);
  const importRows = (
    await loadRows(db, (await readHouseholdRevision(db, alice))!.workspaceId)
  ).filter((row) => row.table === "bankImport");
  let providerId = "replacement-one";
  mockPlaid(async () =>
    Response.json({
      ...accountsResponse(),
      accounts: [
        {
          ...accountsResponse().accounts[0]!,
          account_id: providerId,
          persistent_account_id: "stable-checking",
        },
      ],
    }),
  );
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  providerId = "replacement-two";
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  providerId = "provider-checking";
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  assert.deepEqual(await bankInbox(db, alice), before);
  assert.deepEqual(
    (
      await loadRows(db, (await readHouseholdRevision(db, alice))!.workspaceId)
    ).filter((row) => row.table === "bankImport"),
    importRows,
  );
  const links = await db.bankAccountLink.findMany({
    where: { userId: alice, unlinkedAt: null },
    include: { bankAccount: true },
  });
  assert.equal(links.length, 1);
  assert.equal(links[0]!.bankAccount.providerAccountId, "replacement-two");
  assert.equal(
    await db.bankAccount.count({
      where: { connectionId: h.connection.id, status: "retired" },
    }),
    2,
  );
});

void test("table-backed update Link and disconnect keep feeds and history while stopping balances", async () => {
  const h = await linkedHarness();
  await h.setImports({
    accounts: [storedChecking("Checking")],
    synchronizedAccountIds: ["provider-checking"],
  });
  await h.state();
  const before = await h.book();
  const legacy = await h.saved();
  mockPlaid(async (url) =>
    requestUrl(url).pathname === "/link/token/create"
      ? Response.json({
          link_token: "update-token",
          expiration: "2026-10-26T00:00:00Z",
        })
      : Response.json({ removed: true }),
  );
  const token = await linkBankToken(db, alice, h.connection.id);
  assert.equal(token.linkToken, "update-token");
  await h.api.budget.disconnectBank({
    connectionId: h.connection.id,
    operationId: randomUUID(),
    expectedRevision: await h.revision(),
  });
  assert.equal(
    (
      await db.bankAccount.findFirstOrThrow({
        where: { connectionId: h.connection.id },
      })
    ).status,
    "unavailable",
  );
  assert.equal(
    await db.bankAccountLink.count({
      where: { userId: alice, unlinkedAt: null },
    }),
    1,
  );
  assert.deepEqual(
    (await h.state()).connections[0]!.accounts,
    bankAccountDetails(legacy.imports).accounts,
  );
  const disconnected = await h.saved();
  assert.equal(disconnected.encryptedToken, "");
  assert.deepEqual(disconnected.accountMappings, legacy.accountMappings);
  assert.deepEqual(await h.book(), before);
});

void test("a persistent identity is superseded before the user adds any budget account", async () => {
  const h = await harness();
  const before = (await h.state()).view!.budget;
  let providerId = "first-provider";
  mockPlaid(async () =>
    Response.json({
      ...accountsResponse(),
      accounts: [
        {
          ...accountsResponse().accounts[0]!,
          account_id: providerId,
          persistent_account_id: "stable-unlinked",
        },
      ],
    }),
  );
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  providerId = "next-provider";
  await h.api.budget.plaidReconnect({ connectionId: h.connection.id });
  const rows = await db.bankAccount.findMany({
    where: { connectionId: h.connection.id },
    orderBy: { providerAccountId: "asc" },
  });
  assert.deepEqual(
    rows.map((row) => [row.providerAccountId, row.status]),
    [
      ["first-provider", "retired"],
      ["next-provider", "shared"],
    ],
  );
  assert.equal(rows[0]!.supersededById, rows[1]!.id);
  assert.equal(await db.bankAccountLink.count({ where: { userId: alice } }), 0);
  assert.deepEqual((await h.state()).view!.budget.accounts, before.accounts);
  const decisions = await recordedDecisions("bank.accounts.supersede");
  assert.deepEqual(decisions, [
    {
      connectionId: h.connection.id,
      decisions: [{ rung: 2, from: "first-provider", to: "next-provider" }],
    },
  ]);
});

void test("seeded bank lifecycles never create implicit budget accounts or duplicate feeds", async () => {
  for (const seed of [147, 20261025]) {
    const h = await harness();
    await db.bankConnection.delete({ where: { id: h.connection.id } });
    let randomState = seed;
    const random = () => {
      randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
      return randomState;
    };
    type Item = {
      number: number;
      version: number;
      shared: boolean;
      removed: boolean;
      name: string;
      connectionId?: string;
      accountId?: string;
    };
    const items: Item[] = [];
    let current: Item | undefined;
    const response = (item: Item) => ({
      item: {
        institution_id: "ins-sequence",
        institution_name: "Sequence bank",
      },
      accounts: item.shared
        ? [
            {
              account_id: `provider-${item.number}-${item.version}`,
              persistent_account_id: `persistent-${item.number}`,
              name: item.name,
              official_name: null,
              mask: String(1000 + item.number),
              type: "depository",
              subtype: "checking",
              balances: {
                current: 0,
                available: 0,
                iso_currency_code: "USD",
                unofficial_currency_code: null,
              },
            },
          ]
        : [],
    });
    mockPlaid(async (url, init) => {
      assert.equal(typeof init?.body, "string");
      const body = JSON.parse(init!.body as string) as {
        public_token?: string;
        access_token?: string;
      };
      if (requestUrl(url).pathname === "/item/public_token/exchange") {
        const number = Number(body.public_token);
        return Response.json({
          access_token: `access-${number}`,
          item_id: `sequence-${run}-${seed}-${number}`,
        });
      }
      const item = items[Number(body.access_token?.replace("access-", ""))]!;
      if (requestUrl(url).pathname === "/item/remove") {
        item.removed = true;
        return Response.json({ removed: true });
      }
      if (requestUrl(url).pathname === "/accounts/get")
        return Response.json(response(item));
      if (requestUrl(url).pathname === "/transactions/sync")
        return Response.json({
          ...response(item),
          added: [],
          modified: [],
          removed: [],
          next_cursor: `cursor-${item.number}-${item.version}`,
          has_more: false,
          transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
        });
      throw new Error("Unexpected Plaid request");
    });
    const choices = [
      "link",
      "subset",
      "update",
      "add",
      "disconnect",
      "id",
      "rename",
    ] as const;
    const shuffled = [...choices, ...choices];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = random() % (i + 1);
      [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
    }
    const trace: string[] = [];
    try {
      for (const action of ["link", "update", "add", ...shuffled] as const) {
        const before = (await h.state()).view!.budget.accounts;
        let added: Item | undefined;
        trace.push(action);
        if (action === "link") {
          current = {
            number: items.length,
            version: 0,
            shared: true,
            removed: false,
            name: `Checking ${items.length}`,
          };
          items.push(current);
          const data = response(current);
          const linked = await h.api.budget.plaidExchange({
            publicToken: String(current.number),
            metadata: {
              institution: { institution_id: "ins-sequence" },
              accounts: data.accounts.map((account) => ({
                id: account.account_id,
                name: account.name,
                mask: account.mask,
                type: account.type,
                subtype: account.subtype,
              })),
            },
          });
          current.connectionId = linked.id;
        } else if (current?.connectionId && !current.removed) {
          if (action === "update") await h.api.budget.sync();
          if (action === "disconnect")
            await h.api.budget.disconnectBank({
              connectionId: current.connectionId,
              operationId: randomUUID(),
              expectedRevision: await h.revision(),
            });
          if (action === "subset" || action === "id" || action === "rename") {
            current.shared = action !== "subset";
            if (action === "id") current.version++;
            if (action === "rename") current.name = `Renamed ${random()}`;
            await h.api.budget.plaidReconnect({
              connectionId: current.connectionId,
            });
          }
          if (action === "add" && current.shared) {
            await h.api.budget.sync();
            const synced = await h.state();
            assert.deepEqual(synced.view!.budget.accounts, before);
            const details = synced.connections.find(
              (connection) => connection.id === current!.connectionId,
            )!;
            const account = details.accounts.find(
              (candidate) =>
                !Object.hasOwn(details.accountMappings, candidate.accountId) &&
                !details.unavailableAccountIds?.includes(candidate.accountId),
            );
            assert.equal(
              account?.accountId,
              current.accountId
                ? undefined
                : response(current).accounts[0]!.account_id,
            );
            if (account) {
              await h.api.budget.setupBankAccounts({
                connectionId: current.connectionId,
                operationId: randomUUID(),
                expectedRevision: synced.revision,
                accounts: [
                  {
                    providerAccountId: account.accountId,
                    name: account.name,
                    expectedBalance: 0,
                  },
                ],
              });
              added = current;
            }
          }
        } else {
          trace[trace.length - 1] = `${action} (disconnected)`;
        }
        const after = (await h.state()).view!.budget.accounts;
        if (added) {
          assert.equal(after.length, before.length + 1);
          const created = after.filter(
            (account) => !before.some((previous) => previous.id === account.id),
          );
          assert.equal(created.length, 1);
          added.accountId = created[0]!.id;
        } else {
          if (action === "add" && !current?.removed)
            trace[trace.length - 1] = "add (no new account)";
          assert.deepEqual(after, before);
        }
        assert.deepEqual(
          await liveFeeds(),
          items
            .filter((item) => item.accountId)
            .map((item) => [
              item.connectionId,
              `provider-${item.number}-${item.version}`,
              item.accountId,
            ])
            .sort(),
        );
        const connections = await db.bankConnection.findMany({
          where: { clerkUserId: alice },
        });
        for (const connection of connections) {
          assert.deepEqual(connection.accountMappings, {});
          assertNoAccountLists(connection.imports);
        }
      }
    } catch (error) {
      throw new Error(`seed=${seed}; operations=${trace.join(",")}`, {
        cause: error,
      });
    }
    mock.restoreAll();
  }
});

void test("a provider identity uniqueness failure refuses the update with a friendly conflict", async () => {
  const h = await harness();
  const before = (await h.state()).view!.budget;
  const accounts = ["first", "second"].map((account_id) => ({
    ...accountsResponse().accounts[0]!,
    account_id,
    persistent_account_id: "duplicate-persistent",
  }));
  mockPlaid(async (url) =>
    requestUrl(url).pathname === "/accounts/get"
      ? Response.json({ ...accountsResponse(), accounts })
      : Response.json({
          accounts,
          added: [],
          modified: [],
          removed: [],
          next_cursor: "duplicate",
          has_more: false,
          transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
        }),
  );
  await assert.rejects(h.api.budget.sync(), {
    code: "CONFLICT",
    message: "Your budget changed. Refresh and try again.",
  });
  const state = await h.state();
  assert.equal(
    state.connections[0]!.error,
    "Your budget changed. Refresh and try again.",
  );
  assert.equal(
    await db.bankAccount.count({ where: { connectionId: h.connection.id } }),
    0,
  );
  assert.deepEqual(state.view!.budget, before);
});

void test("an ended provider feed preserves old import eligibility across a successor with a later start date", async () => {
  const h = await linkedHarness();
  const [record] = importRecords(
    h.connection.id,
    importFact("corrected-old-import"),
  );
  assert.ok(record);
  await h.setImports({ records: [record] });
  const before = await h.state();
  assert.equal(before.imports.length, 1);
  const old = await db.bankAccount.findFirstOrThrow({
    where: { connectionId: h.connection.id },
    include: { link: true },
  });
  await db.bankAccountLink.update({
    where: { id: old.link!.id },
    data: { unlinkedAt: new Date() },
  });
  const successor = await db.bankAccount.create({
    data: {
      connectionId: h.connection.id,
      providerAccountId: "recovered-provider",
      name: "Checking",
      type: "depository",
      link: {
        create: {
          workspaceId: old.link!.workspaceId,
          userId: alice,
          accountId: "cash",
          startDate: "2026-10-25",
        },
      },
    },
  });
  await db.bankAccount.update({
    where: { id: old.id },
    data: { status: "retired", supersededById: successor.id },
  });
  const after = await h.state();
  assert.deepEqual(after.imports, before.imports);
  await h.api.budget.resolveImport({
    connectionId: h.connection.id,
    logicalId: record.id,
    expectedRevision: after.revision,
    command: {
      type: "transaction.upsert",
      id: randomUUID(),
      transactionId: "corrected-old-entry",
      accountId: "cash",
      date: record.current.date,
      amount: -record.current.amountCents,
      payee: "Coffee shop",
      categoryId: "dining",
      status: "posted",
    },
  });
  assert.equal(
    (await h.state()).view!.budget.transactions.find(
      (transaction) => transaction.id === "corrected-old-entry",
    )!.accountId,
    "cash",
  );
});

void test("cross-connection recovery retires each source and keeps original import boundaries through later replacements", async (t) => {
  pinSetupDay(t);
  const h = await linkedHarness();
  const today = "2026-10-31";
  await recordPurchase(h, "recovery-history");
  await reconcileChecking(h, today);
  const original = {
    accountId: "provider-checking",
    name: "Checking",
    officialName: null,
    mask: "1234",
    type: "depository",
    subtype: "checking",
    currency: "USD",
    currentBalance: 95,
    availableBalance: 95,
  };
  const historical = applyTransactionSync(
    [],
    {
      added: [{ ...importFact("before-original-start"), date: "2026-09-01" }],
      modified: [],
      removed: [],
    },
    h.connection.id,
  ).records[0]!;
  await h.setImports({
    institutionId: "ins-chase",
    institutionName: "Chase",
    accounts: [original],
    records: [historical],
  });
  await db.bankConnection.update({
    where: { id: h.connection.id },
    data: { unavailableAccountIds: [original.accountId], error: null },
  });
  const before = (await h.state()).view!.budget;
  const workspaceId = (await readHouseholdRevision(db, alice))!.workspaceId;
  const originalImports = async () =>
    (await loadRows(db, workspaceId)).filter(
      (row) =>
        row.table === "bankImport" &&
        row.data?.connectionId === h.connection.id,
    );
  const originals = await originalImports();
  const chain = [h.connection.id];
  for (const providerId of ["replacement-checking", "final-checking"]) {
    const target = await db.bankConnection.create({
      data: {
        clerkUserId: alice,
        itemId: randomUUID(),
        encryptedToken: encryptBankToken("replacement-access", alice),
        lastSyncedAt: new Date(),
        accountMappings: {},
        imports: {
          institutionId: "ins-chase",
          institutionName: "Chase",
          accounts: [{ ...original, accountId: providerId }],
          synchronizedAccountIds: [providerId],
          transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
        },
      },
    });
    await h.api.budget.setupBankAccounts({
      connectionId: target.id,
      operationId: randomUUID(),
      expectedRevision: await h.revision(),
      accounts: [
        {
          providerAccountId: providerId,
          name: "Checking",
          expectedBalance: 95,
          existingAccountId: "cash",
        },
      ],
    });
    chain.push(target.id);
    const accounts = await db.bankAccount.findMany({
      where: { connectionId: { in: chain } },
      include: { supersededBy: true },
    });
    assert.deepEqual(
      accounts
        .map((account) => [
          account.connectionId,
          account.status,
          account.supersededBy?.connectionId,
        ])
        .sort(),
      chain
        .map((id, index) => [
          id,
          id === target.id ? "shared" : "retired",
          chain[index + 1],
        ])
        .sort(),
    );
    const successor = accounts.find(
      (account) => account.connectionId === target.id,
    )!;
    const after = await h.state();
    assert.deepEqual(after.view!.budget, before);
    assert.deepEqual(after.imports, []);
    assert.deepEqual(
      after.connections.map(({ id, error }) => [id, error]).sort(),
      chain.map((id) => [id, null]).sort(),
    );
    await db.bankAccount.update({
      where: { id: successor.id },
      data: { status: "unavailable" },
    });
  }
  assert.deepEqual(await originalImports(), originals);
  const eligible = applyTransactionSync(
    [historical],
    {
      added: [
        { ...importFact("original-boundary-purchase"), date: "2026-10-20" },
      ],
      modified: [],
      removed: [],
    },
    h.connection.id,
  ).records;
  await h.setImports({
    institutionId: "ins-chase",
    institutionName: "Chase",
    accounts: [original],
    records: eligible,
  });
  const inbox = (await h.state()).imports;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0]!.accountId, "cash");
  const record = eligible.find((item) => item.id !== historical.id)!;
  await h.api.budget.resolveImport({
    connectionId: h.connection.id,
    logicalId: record.id,
    expectedFingerprint: bankImportFingerprint(record),
    expectedRevision: await h.revision(),
    ignore: true,
  });
  assert.deepEqual((await h.state()).imports, []);
  assert.deepEqual((await h.state()).view!.budget, before);
});

void test("duplicate repair preserves older provider chains when it removes their intermediate connection", async () => {
  const h = await duplicatedCards();
  const oldDetails = bankAccountDetails((await h.saved()).imports);
  const historical = applyTransactionSync(
    [],
    {
      added: [
        {
          ...importFact("ancestor-history"),
          providerAccountId: "old-gold",
          date: "2026-09-01",
        },
      ],
      modified: [],
      removed: [],
    },
    h.connection.id,
  ).records[0]!;
  await h.setImports({ ...oldDetails, records: [historical] });
  await h.state();
  const ancestor = await db.bankAccount.findFirstOrThrow({
    where: { connectionId: h.connection.id },
  });
  await db.bankAccountLink.update({
    where: { bankAccountId: ancestor.id },
    data: { unlinkedAt: new Date() },
  });
  const middle = await db.bankConnection.create({
    data: {
      clerkUserId: alice,
      itemId: randomUUID(),
      encryptedToken: encryptBankToken("intermediate-access", alice),
      createdAt: h.connection.createdAt,
      lastSyncedAt: new Date(),
      accountMappings: {},
      imports: {
        institutionId: "ins-amex",
        institutionName: "Amex",
        transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
      },
      bankAccounts: {
        create: {
          providerAccountId: "middle-gold",
          name: "Gold",
          mask: "1001",
          type: "credit",
          subtype: "credit card",
          currency: "USD",
          currentBalance: 435.08,
          historyComplete: true,
          link: {
            create: {
              workspaceId: (await readHouseholdRevision(db, alice))!
                .workspaceId,
              userId: alice,
              accountId: "original-gold",
              startDate: "2026-10-01",
            },
          },
        },
      },
    },
    include: { bankAccounts: true },
  });
  const middleRetired = await db.bankAccount.create({
    data: {
      connectionId: middle.id,
      providerAccountId: "middle-old-gold",
      name: "Gold",
      mask: "1001",
      type: "credit",
      subtype: "credit card",
      currency: "USD",
      currentBalance: 435.08,
      status: "retired",
      supersededById: middle.bankAccounts[0]!.id,
    },
  });
  await db.bankAccount.update({
    where: { id: ancestor.id },
    data: { status: "retired", supersededById: middleRetired.id },
  });
  const fetcher = mockRepairPlaid(replacementLive);
  const selection = {
    retiredConnectionId: middle.id,
    replacementConnectionId: h.replacement.id,
  };
  const plan = await banks.previewDuplicateBankRepair(db, alice, selection);
  await banks.repairDuplicateBankAccounts(db, alice, {
    ...selection,
    operationId: randomUUID(),
    expectedPlanHash: plan.hash,
  });
  assert.deepEqual(plaidRequests(fetcher), [
    ["/accounts/get", "replacement-access"],
    ["/item/remove", "intermediate-access"],
  ]);
  const target = await db.bankAccount.findFirstOrThrow({
    where: { connectionId: h.replacement.id, providerAccountId: "new-gold" },
  });
  assert.equal(
    (await db.bankAccount.findUniqueOrThrow({ where: { id: ancestor.id } }))
      .supersededById,
    target.id,
  );
  await h.setImports({
    ...oldDetails,
    records: applyTransactionSync(
      [historical],
      {
        added: [
          {
            ...importFact("ancestor-post-start"),
            providerAccountId: "old-gold",
            date: "2026-10-20",
          },
        ],
        modified: [],
        removed: [],
      },
      h.connection.id,
    ).records,
  });
  const state = await h.state();
  assert.equal(state.imports.length, 1);
  assert.equal(
    state.imports[0]!.logicalId,
    `plaid:${h.connection.id}:ancestor-post-start`,
  );
  assert.equal(state.imports[0]!.accountId, "original-gold");
});

void test("one institution failing leaves the user's other connections updating, and each reports its outcome", async () => {
  const h = await harness();
  const healthy = await db.bankConnection.create({
    data: {
      id: `zz-connection-${randomUUID()}`,
      clerkUserId: alice,
      itemId: `item-${randomUUID()}`,
      encryptedToken: encryptBankToken("healthy-access-token", alice),
      imports: {},
      accountMappings: {},
    },
  });
  mock.method(
    globalThis,
    "fetch",
    async (url: string | URL | Request, init?: RequestInit) => {
      const { access_token } = JSON.parse(init!.body as string) as {
        access_token: string;
      };
      if (access_token === "private-access-token")
        return Response.json(
          {
            error_code: "INSTITUTION_DOWN",
            error_message: "private provider details",
            request_id: "req-down-8",
          },
          { status: 503 },
        );
      const path = requestUrl(url).pathname;
      if (path === "/item/get") return Response.json(itemResponse());
      if (path === "/transactions/sync")
        return Response.json({
          added: [],
          modified: [],
          removed: [],
          next_cursor: "next",
          has_more: false,
          accounts: [],
          transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
        });
      assert.equal(path, "/accounts/get");
      return Response.json({ ...accountsResponse(), accounts: [] });
    },
  );
  const result = await syncBanks(db, alice);
  assert.deepEqual(
    result.outcomes.map(({ connectionId, kind }) => ({ connectionId, kind })),
    [
      { connectionId: h.connection.id, kind: "failed" },
      { connectionId: healthy.id, kind: "synced" },
    ],
  );
  const [failed, synced] = await Promise.all([
    h.saved(),
    db.bankConnection.findUniqueOrThrow({ where: { id: healthy.id } }),
  ]);
  assert.match(failed.error!, /Plaid request id: req-down-8/);
  assert.equal(failed.lastSyncedAt, null);
  assert.ok(failed.lastAttemptAt);
  assert.ok(synced.lastSyncedAt);
  assert.equal(synced.cursor, "next");
});

void test(
  "two overlapping updates of one connection commit once; the later is deferred and imports nothing",
  { timeout: 30_000 },
  async () => {
    const h = await linkedHarness();
    const gate = requestGate(2);
    mockPlaid(async (url: string | URL | Request) => {
      if (requestUrl(url).pathname === "/transactions/sync")
        return Response.json({
          added: [
            plaidTransaction({
              transaction_id: "overlap-coffee",
              name: "Coffee",
            }),
          ],
          modified: [],
          removed: [],
          next_cursor: "next",
          has_more: false,
          accounts: accountsResponse().accounts,
          transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
        });
      assert.equal(requestUrl(url).pathname, "/accounts/get");
      await gate.pause();
      return Response.json(accountsResponse());
    });
    const updates = [syncBanks(db, alice), syncBanks(db, alice)];
    await gate.whilePending(Promise.race(updates));
    const results = await Promise.all(updates);
    assert.deepEqual(
      results
        .map(({ outcomes, imported }) => [outcomes[0]!.kind, imported])
        .sort(),
      [
        ["deferred", 0],
        ["synced", 1],
      ],
    );
    assert.equal((await bankInbox(db, alice)).length, 1);
    assert.equal((await h.saved()).cursor, "next");
  },
);

void test("an update limited to some connections leaves the member's others untouched", async () => {
  const h = await harness();
  const named = await db.bankConnection.create({
    data: {
      id: `zz-connection-${randomUUID()}`,
      clerkUserId: alice,
      itemId: `item-${randomUUID()}`,
      encryptedToken: encryptBankToken("named-access-token", alice),
      imports: {},
      accountMappings: {},
    },
  });
  const fetcher = mockPlaid(async (url) => {
    if (requestUrl(url).pathname === "/transactions/sync")
      return Response.json({
        added: [],
        modified: [],
        removed: [],
        next_cursor: "next",
        has_more: false,
        accounts: [],
        transactions_update_status: "HISTORICAL_UPDATE_COMPLETE",
      });
    return Response.json({ ...accountsResponse(), accounts: [] });
  });
  const result = await syncBanks(db, alice, { connectionIds: [named.id] });
  assert.deepEqual(result.outcomes, [
    { connectionId: named.id, kind: "synced" },
  ]);
  assert.deepEqual(plaidRequests(fetcher), [
    ["/item/get", "named-access-token"],
    ["/transactions/sync", "named-access-token"],
    ["/accounts/get", "named-access-token"],
  ]);
  assert.equal((await h.saved()).lastSyncedAt, null);
});
