import assert from "node:assert/strict";
import test from "node:test";
import { plaidReceivedRedirectUri } from "../../src/components/banks/plaid-link-session";

import { createPlaidClient } from "../../src/server/integrations/plaid";
import {
  IntegrationError,
  readJsonResponse,
} from "../../src/server/integrations/validation";

const raw = (id: string) => ({
  transaction_id: id,
  account_id: "checking",
  pending_transaction_id: null,
  pending: false,
  amount: 10,
  iso_currency_code: "USD",
  date: "2026-10-10",
  name: "Store",
});
const rawAccount = (id: string, current: number) => ({
  account_id: id,
  name: id,
  official_name: null,
  mask: "1234",
  type: "depository",
  subtype: "checking",
  balances: {
    current,
    available: current,
    iso_currency_code: "USD",
    unofficial_currency_code: null,
  },
});
const page = (overrides: Record<string, unknown> = {}) => ({
  added: [],
  modified: [],
  removed: [],
  next_cursor: "done",
  has_more: false,
  ...overrides,
});
void test("Plaid sync buffers all pages and restarts from original cursor after pagination mutation", async () => {
  const cursors: unknown[] = [];
  let attempt = 0;
  const fakeFetch: typeof fetch = async (_url, init) => {
    assert.equal(typeof init?.body, "string");
    cursors.push(
      (JSON.parse(init?.body as string) as { cursor: unknown }).cursor,
    );
    attempt += 1;
    if (attempt === 1)
      return Response.json(
        page({
          added: [raw("stale")],
          modified: [raw("stale-modified")],
          removed: [
            { transaction_id: "stale-removed", account_id: "checking" },
          ],
          accounts: [rawAccount("discarded", 999)],
          next_cursor: "page-2",
          has_more: true,
        }),
      );
    if (attempt === 2)
      return Response.json(
        { error_code: "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" },
        { status: 400 },
      );
    if (attempt === 3)
      return Response.json(
        page({
          added: [raw("final-1")],
          accounts: [rawAccount("checking", 100)],
          next_cursor: "page-2b",
          has_more: true,
        }),
      );
    return Response.json(
      page({
        modified: [raw("final-2")],
        accounts: [rawAccount("savings", 200)],
        removed: [{ transaction_id: "removed-1", account_id: "checking" }],
      }),
    );
  };
  const result = await createPlaidClient(
    { clientId: "id", secret: "secret", environment: "sandbox" },
    fakeFetch,
  ).syncTransactions("private-token", "saved-cursor");
  assert.deepEqual(cursors, [
    "saved-cursor",
    "page-2",
    "saved-cursor",
    "page-2b",
  ]);
  assert.deepEqual(
    result.added.map((transaction) => transaction.providerTransactionId),
    ["final-1"],
  );
  assert.deepEqual(
    result.modified.map((item) => item.providerTransactionId),
    ["final-2"],
  );
  assert.deepEqual(
    result.removed.map((item) => item.providerTransactionId),
    ["removed-1"],
  );
  assert.equal(result.nextCursor, "done");
  assert.deepEqual(
    result.accounts.map((account) => [
      account.accountId,
      account.currentBalance,
    ]),
    [
      ["checking", 100],
      ["savings", 200],
    ],
  );
});

void test("Plaid restarts the whole sync when paginated account balances disagree", async () => {
  let calls = 0;
  const cursors: unknown[] = [];
  const client = createPlaidClient(
    { clientId: "id", secret: "secret", environment: "sandbox" },
    async (_url, init) => {
      cursors.push(
        (JSON.parse(init?.body as string) as { cursor: unknown }).cursor,
      );
      calls++;
      if (calls === 1)
        return Response.json(
          page({
            added: [raw("discarded")],
            accounts: [rawAccount("checking", 100)],
            next_cursor: "page-two",
            has_more: true,
          }),
        );
      return Response.json(
        page({
          added: [raw(calls === 2 ? "conflict" : "final")],
          accounts: [rawAccount("checking", 80)],
        }),
      );
    },
  );
  const result = await client.syncTransactions("token", "original");
  assert.deepEqual(cursors, ["original", "page-two", "original"]);
  assert.deepEqual(
    result.added.map((record) => record.providerTransactionId),
    ["final"],
  );
  assert.equal(result.accounts[0]!.currentBalance, 80);
});

void test("Plaid refuses stalled pagination, missing credentials and leaking provider error messages", async () => {
  assert.throws(() =>
    createPlaidClient({
      clientId: "",
      secret: "secret",
      environment: "sandbox",
    }),
  );
  const stalled: typeof fetch = async () =>
    Response.json(page({ has_more: true, next_cursor: "same" }));
  await assert.rejects(
    createPlaidClient(
      { clientId: "id", secret: "secret", environment: "sandbox" },
      stalled,
    ).syncTransactions("token", "same"),
    /did not advance/,
  );
  const failing: typeof fetch = async () =>
    Response.json(
      { error_code: "INVALID_ACCESS_TOKEN", error_message: "sensitive-token" },
      { status: 400 },
    );
  await assert.rejects(
    createPlaidClient(
      { clientId: "id", secret: "secret", environment: "sandbox" },
      failing,
    ).syncTransactions("token"),
    (error: unknown) =>
      error instanceof IntegrationError &&
      error.code === "INVALID_ACCESS_TOKEN" &&
      !error.message.includes("sensitive-token"),
  );
});

void test("Plaid OAuth sends the registered redirect for initial and update Link sessions", async () => {
  const requests: Record<string, unknown>[] = [];
  const plaid = createPlaidClient(
    {
      clientId: "id",
      secret: "secret",
      environment: "production",
      redirectUri: "https://caishen.example/banks/oauth",
    },
    async (url, init) => {
      assert.equal(url, "https://production.plaid.com/link/token/create");
      requests.push(
        JSON.parse(init?.body as string) as Record<string, unknown>,
      );
      return Response.json({
        link_token: "link-session",
        expiration: "2026-10-20T12:00:00Z",
      });
    },
  );
  await plaid.createLinkToken("alice");
  await plaid.createLinkToken("alice", "private-access-token");
  assert.equal(
    requests[0]!.redirect_uri,
    "https://caishen.example/banks/oauth",
  );
  assert.equal(requests[1]!.redirect_uri, requests[0]!.redirect_uri);
  const received = `${String(requests[0]!.redirect_uri)}?oauth_state_id=resume`;
  assert.equal(plaidReceivedRedirectUri(received), received);
  assert.deepEqual(requests[0]!.products, ["transactions"]);
  assert.equal(requests[0]!.access_token, undefined);
  assert.equal(requests[1]!.products, undefined);
  assert.equal(requests[1]!.access_token, "private-access-token");
  assert.deepEqual(requests[1]!.user, { client_user_id: "alice" });
});

void test("Plaid rejects unsupported OAuth redirects and allows sandbox HTTP only on loopback", () => {
  const config = {
    clientId: "id",
    secret: "secret",
    environment: "production" as const,
  };
  for (const redirectUri of [
    undefined,
    "/banks/oauth",
    "http://caishen.example/banks/oauth",
    "https://caishen.example/banks/oauth?next=/budget",
    "https://caishen.example/banks/oauth#fragment",
    "https://user:password@caishen.example/banks/oauth",
  ])
    assert.throws(
      () => createPlaidClient({ ...config, redirectUri }),
      /PLAID_REDIRECT_URI/,
    );
  assert.throws(
    () =>
      createPlaidClient({
        ...config,
        environment: "sandbox",
        redirectUri: "http://caishen.example/banks/oauth",
      }),
    /PLAID_REDIRECT_URI/,
  );
  for (const redirectUri of [
    "http://localhost:3000/banks/oauth",
    "http://127.0.0.1:3000/banks/oauth",
    "http://[::1]:3000/banks/oauth",
  ])
    assert.doesNotThrow(() =>
      createPlaidClient({ ...config, environment: "sandbox", redirectUri }),
    );
});

void test("Plaid account details preserve cached currency balances and exclude unrelated provider fields", async () => {
  const plaid = createPlaidClient(
    { clientId: "id", secret: "secret", environment: "sandbox" },
    async (url, init) => {
      assert.equal(url, "https://sandbox.plaid.com/accounts/get");
      assert.equal(
        (JSON.parse(init?.body as string) as { access_token: string })
          .access_token,
        "private-token",
      );
      return Response.json({
        accounts: [
          {
            account_id: "amex-card",
            name: "Everyday card",
            official_name: "American Express Card",
            mask: "1001",
            type: "credit",
            subtype: "credit card",
            balances: {
              current: 123.45,
              available: null,
              iso_currency_code: "USD",
              unofficial_currency_code: null,
            },
            account_number: "never-expose-this",
          },
          {
            account_id: "chase-checking",
            name: "Checking",
            official_name: null,
            mask: null,
            type: "depository",
            subtype: "checking",
            balances: {
              current: null,
              available: 500,
              iso_currency_code: "USD",
              unofficial_currency_code: null,
            },
          },
        ],
        item: {
          institution_id: "institution-1",
          institution_name: "Bank",
          webhook: "private-webhook",
        },
      });
    },
  );
  const result = await plaid.getAccounts("private-token");
  assert.deepEqual(result, {
    accounts: [
      {
        accountId: "amex-card",
        name: "Everyday card",
        officialName: "American Express Card",
        mask: "1001",
        type: "credit",
        subtype: "credit card",
        currentBalance: 123.45,
        availableBalance: null,
        currency: "USD",
      },
      {
        accountId: "chase-checking",
        name: "Checking",
        officialName: null,
        mask: null,
        type: "depository",
        subtype: "checking",
        currentBalance: null,
        availableBalance: 500,
        currency: "USD",
      },
    ],
    institutionId: "institution-1",
    institutionName: "Bank",
  });
});

void test("provider response reader enforces streaming byte limits and JSON validity", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('"' + "x".repeat(50)));
      controller.enqueue(new TextEncoder().encode("x".repeat(49) + '"'));
      controller.close();
    },
  });
  await assert.rejects(
    readJsonResponse(new Response(body), "test", 100),
    /too much data/,
  );
  await assert.rejects(
    readJsonResponse(new Response("not json"), "test"),
    /invalid JSON/,
  );
  assert.deepEqual(
    await readJsonResponse(Response.json({ success: true }), "test"),
    { success: true },
  );
});

void test("Plaid sync reads each transaction on its own and reports the ones it cannot import", async () => {
  const result = await createPlaidClient(
    { clientId: "id", secret: "secret", environment: "sandbox" },
    async () =>
      Response.json(
        page({
          added: [
            raw("usd"),
            { ...raw("eur"), iso_currency_code: "EUR", amount: 12.5 },
            { ...raw("no-id"), transaction_id: undefined },
          ],
          modified: [{ ...raw("bad-amount"), amount: 1.005 }],
          removed: [
            { transaction_id: "gone", account_id: "checking" },
            { transaction_id: "no-account" },
          ],
        }),
      ),
  ).syncTransactions("token", "cursor");
  assert.deepEqual(
    result.added.map((record) => record.providerTransactionId),
    ["usd"],
  );
  assert.deepEqual(result.modified, []);
  assert.deepEqual(
    result.removed.map((record) => record.providerTransactionId),
    ["gone"],
  );
  assert.deepEqual(result.skipped, {
    quarantined: [
      {
        providerTransactionId: "eur",
        providerAccountId: "checking",
        reason: "unsupported_currency",
        pending: false,
        date: "2026-10-10",
        name: "Store",
        amount: 12.5,
        currency: "EUR",
      },
      {
        providerTransactionId: "bad-amount",
        providerAccountId: "checking",
        reason: "unreadable",
        pending: false,
        date: "2026-10-10",
        name: "Store",
        amount: 1.005,
        currency: "USD",
      },
    ],
    unidentifiable: 2,
  });
  assert.equal(result.nextCursor, "done");
});
