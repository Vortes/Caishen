import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { budgetDay } from "../../src/domain/calendar-date";
import { PrismaClient } from "../../src/generated/prisma";
import { assertDevelopmentDatabase } from "../../src/server/dev/development-database";
import {
  applyTransactionSync,
  normalizePlaidTransaction,
} from "../../src/server/integrations/transactions";
import { jsonValue } from "../../src/server/services/safety";
import { createBankConnection } from "./fixtures";
import { plaidTransaction } from "./plaid-fake";
import { createCaishenMcpServer } from "../../src/server/mcp/tools";

assertDevelopmentDatabase(process.env);
const db = new PrismaClient();
const users: string[] = [];

test.after(async () => {
  await db.workspace.deleteMany({
    where: { members: { some: { clerkUserId: { in: users } } } },
  });
  await db.user.deleteMany({ where: { clerkUserId: { in: users } } });
  await db.$disconnect();
});

// A connected assistant, speaking MCP to the server as one Caishen user.
async function assistant(t: TestContext, access: "read" | "change") {
  const userId = `test-mcp-${randomUUID()}`;
  users.push(userId);
  const server = createCaishenMcpServer({
    userId,
    access,
    origin: "https://caishen.example",
  });
  const client = new Client({ name: "test-assistant", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  t.after(() => client.close());
  const call = async (name: string, input: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: input });
    const [content] = result.content as { type: string; text: string }[];
    assert.equal(content?.type, "text");
    return { refused: result.isError === true, text: content.text };
  };
  return {
    userId,
    tools: async () => (await client.listTools()).tools,
    refusal: async (name: string, input?: Record<string, unknown>) => {
      const result = await call(name, input);
      assert.ok(result.refused, `${name} was expected to be refused`);
      return result.text;
    },
    /** A tool's reply, which must not be a refusal. */
    ask: async <Reply = Record<string, unknown>>(
      name: string,
      input?: Record<string, unknown>,
    ) => {
      const result = await call(name, input);
      assert.ok(!result.refused, `${name} was refused: ${result.text}`);
      return JSON.parse(result.text) as Reply;
    },
  };
}

const reads = [
  "get_banks",
  "get_month",
  "get_partner",
  "get_spending",
  "list_transactions",
];

void test("an assistant that may only read is offered no tool that changes anything", async (t) => {
  const reader = await assistant(t, "read");
  const tools = await reader.tools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), reads);
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint === true));
});

void test("an assistant that may make changes is warned about every change but setting up and updating from the banks", async (t) => {
  const writer = await assistant(t, "change");
  const tools = await writer.tools();
  const names = (list: typeof tools) => list.map((tool) => tool.name).sort();
  // Inviting a partner and deleting the account only hand back a link to
  // the page where the user does it.
  assert.deepEqual(
    names(tools.filter((tool) => tool.annotations?.readOnlyHint)),
    [...reads, "delete_caishen_account", "invite_partner"].sort(),
  );
  const changing = tools.filter((tool) => !tool.annotations?.readOnlyHint);
  assert.deepEqual(names(changing), [
    "change_budget",
    "disconnect_partner",
    "join_partner",
    "manage_invitation",
    "resolve_bank_item",
    "setup_budget",
    "sync_banks",
  ]);
  assert.deepEqual(
    names(changing.filter((tool) => !tool.annotations?.destructiveHint)),
    ["setup_budget", "sync_banks"],
  );
});

void test("an assistant sets up a budget, records a purchase, reads it back, and undoes it", async (t) => {
  const writer = await assistant(t, "change");
  assert.match(
    await writer.refusal("get_month", { month: "2026-10" }),
    /no budget yet. Create one with setup_budget/,
  );
  assert.deepEqual(
    await writer.ask("setup_budget", {
      name: "Sam",
      timezone: "America/Los_Angeles",
      categories: [{ name: "Groceries", group: "Everyday" }],
    }),
    { created: true, categories: 1 },
  );

  await writer.ask("change_budget", {
    command: {
      type: "account.add",
      accountId: "checking",
      name: "Checking",
      kind: "cash",
      openingBalance: 100_000,
    },
  });
  const purchase = await writer.ask<{ operationId: string }>("change_budget", {
    command: {
      type: "transaction.upsert",
      transactionId: "market",
      accountId: "checking",
      date: budgetDay("America/Los_Angeles"),
      amount: -2_500,
      payee: "Corner Market",
    },
  });

  const listed = () =>
    writer.ask<{ transactions: { payee: string; amount: number }[] }>(
      "list_transactions",
      { payee: "corner" },
    );
  assert.deepEqual(
    (await listed()).transactions.map(({ payee, amount }) => [payee, amount]),
    [["Corner Market", -2_500]],
  );

  await writer.ask("change_budget", {
    command: { type: "revert", targetOperationId: purchase.operationId },
  });
  assert.deepEqual((await listed()).transactions, []);
});

const bankPurchase = {
  type: "transaction.upsert",
  transactionId: "from-bank",
  accountId: "checking",
  date: "2026-10-12",
  amount: -2_500,
  payee: "Corner Market",
};

void test("bank item resolution accepts a transaction for lookup and refuses a budgeting command", async (t) => {
  const writer = await assistant(t, "change");
  await writer.ask("setup_budget", {
    name: "Sam",
    timezone: "America/Los_Angeles",
  });
  const item = {
    connectionId: "no-such-connection",
    logicalId: "no-such-item",
    fingerprint: "0".repeat(64),
  };
  // A transaction passes the tool's own checks and reaches the app, which
  // knows no such bank connection.
  assert.match(
    await writer.refusal("resolve_bank_item", {
      ...item,
      command: bankPurchase,
    }),
    /^NOT_FOUND$/,
  );
  assert.match(
    await writer.refusal("resolve_bank_item", {
      ...item,
      command: {
        type: "assign",
        categoryId: "groceries",
        month: "2026-10",
        amount: 2_500,
      },
    }),
    /Input validation error/,
  );
});

void test("recording a bank inbox item creates one transaction and clears the inbox", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-10-18T12:00:00Z"),
  });
  const writer = await assistant(t, "change");
  await writer.ask("setup_budget", {
    name: "Sam",
    timezone: "America/Los_Angeles",
  });
  await writer.ask("change_budget", {
    command: {
      type: "account.add",
      accountId: "checking",
      name: "Checking",
      kind: "cash",
      openingBalance: 100_000,
    },
  });
  const connectionId = randomUUID();
  const fact = normalizePlaidTransaction(
    plaidTransaction({
      transaction_id: "coffee",
      account_id: "bank-checking",
      date: "2026-10-12",
      amount: 25,
      name: "Corner Market",
    }),
  );
  const { records } = applyTransactionSync(
    [],
    { added: [fact], modified: [], removed: [] },
    connectionId,
  );
  t.after(async () => {
    await db.bankConnection.deleteMany({ where: { id: connectionId } });
  });
  await createBankConnection(db, {
    data: {
      id: connectionId,
      clerkUserId: writer.userId,
      itemId: randomUUID(),
      encryptedToken: "unused",
      imports: jsonValue({ records }),
      accountMappings: {
        "bank-checking": { accountId: "checking", startDate: "2026-10-02" },
      },
    },
  });
  const { inbox } = await writer.ask<{
    inbox: { connectionId: string; logicalId: string; fingerprint: string }[];
  }>("get_banks");
  assert.equal(inbox.length, 1);
  const item = inbox[0]!;
  assert.equal(item.connectionId, connectionId);
  await writer.ask("resolve_bank_item", {
    connectionId: item.connectionId,
    logicalId: item.logicalId,
    fingerprint: item.fingerprint,
    command: bankPurchase,
  });
  assert.deepEqual((await writer.ask("get_banks")).inbox, []);
  const listed = await writer.ask<{
    transactions: { id: string; amount: number; providerId: string }[];
  }>("list_transactions", { payee: "Corner Market" });
  assert.deepEqual(
    listed.transactions.map(({ id, amount, providerId }) => [
      id,
      amount,
      providerId,
    ]),
    [["from-bank", -2_500, "coffee"]],
  );
});
