import assert from "node:assert/strict";
import test from "node:test";
import {
  commandSchema,
  execute,
  executeWithChanges,
  personalLedger,
} from "../../src/domain/engine";
import {
  bookToRows,
  rowKey,
  rowVisibleTo,
  sameJson,
  type ChangeSet,
  type WireRow,
} from "../../src/domain/rows";
import { buildCommandCorpus, type CorpusStep } from "./fixtures/command-corpus";

const corpus = buildCommandCorpus();
const commandTypes = commandSchema.options.map(
  (option) => option.shape.type.value,
);
const key = (row: WireRow) => `${row.table} ${row.id}`;
const keys = (changeSet: ChangeSet) => changeSet.after.map(key);
function step(type: CorpusStep["command"]["type"]): CorpusStep {
  const match = corpus.steps.find((item) => item.command.type === type);
  assert.ok(match, `Missing corpus step: ${type}`);
  return match;
}

void test("the test runner preloads the change-set oracle for execute and executeWithChanges", async () => {
  execute(corpus.book, "alex", {
    type: "income.expect",
    id: "oracle-installed",
    month: "2026-04",
    amount: 1,
  });
  // Importing the oracle also installs it, so run both entry points first.
  const { oracleChecks } = await import("../change-set-oracle");
  assert.equal(
    oracleChecks(),
    corpus.steps.length + 1,
    "load tests/change-set-oracle.ts in every test process",
  );
});

void test("the corpus runs every command type", () => {
  const run = new Set(corpus.steps.map((item) => item.command.type));
  assert.deepStrictEqual(
    commandTypes.filter((type) => !run.has(type)),
    [],
    "add every new command type to tests/domain/fixtures/command-corpus.ts",
  );
});

void test("every corpus change set identifies its operation and changes at least one row", () => {
  for (const item of corpus.steps) {
    assert.equal(item.changeSet.operationId, item.command.id);
    assert.ok(
      item.changeSet.after.length > 0,
      `${item.command.type} (${item.command.id})`,
    );
  }
});

void test("a partner's browser computes the change set the server computes for their rows", () => {
  const compared = new Set<CorpusStep["command"]["type"]>();
  for (const item of corpus.steps) {
    if (item.command.type === "partner.settle") continue;
    const ledger = personalLedger(item.before, item.actorId);
    const { changeSet } = executeWithChanges(
      ledger,
      item.actorId,
      item.command,
      item.source,
    );
    const visible = (rows: WireRow[]) =>
      rows.filter((row) => rowVisibleTo(row, item.actorId));
    const server = {
      ...item.changeSet,
      after: visible(item.changeSet.after),
      before: visible(item.changeSet.before),
    };
    assert.ok(
      sameJson(changeSet, server),
      `${item.command.type} (${item.command.id})`,
    );
    compared.add(item.command.type);
  }
  const eligible = commandTypes.filter((type) => type !== "partner.settle");
  assert.deepStrictEqual(compared, new Set(eligible));
});

void test("change sets include the rows a command changes far from itself", () => {
  const reconcile = step("account.reconcile");
  const transactions = reconcile.changeSet.after.filter(
    (row) => row.table === "transaction",
  );
  assert.deepStrictEqual(
    transactions.map((row) => row.data?.id).sort(),
    [
      step("account.add").command.id,
      "groceries",
      "warehouse",
      "unreviewed",
      "paycheck",
      "move",
      "register-payment-1:2026-01-20",
      "register-payment-4:2026-01-10:car",
      "car-payment",
      "register-payment-5:2026-01-14:car",
    ].sort(),
  );
  for (const row of transactions) {
    assert.equal(row.data?.accountId, "checking", row.id);
    assert.equal(row.data?.reconciled, true, row.id);
  }
  assert.ok(
    keys(reconcile.changeSet).includes(`account ${rowKey("alex", "checking")}`),
  );
  // Editing a loan payment from the register re-adds its payment, which
  // moves it after later payments.
  const loanEdit = corpus.steps.find(
    (item) =>
      item.command.type === "transaction.upsert" &&
      item.command.transactionId === "car-payment" &&
      item.command.revision !== undefined,
  )!;
  const paymentId = loanEdit.after.budgets.alex!.transactions.find(
    (transaction) => transaction.id === "car-payment",
  )!.linkedId!;
  const payment = loanEdit.changeSet.after.find(
    (row) =>
      row.table === "loanPayment" &&
      row.id === rowKey("alex", "car", paymentId),
  );
  assert.ok(payment?.table === "loanPayment");
  assert.equal(payment.data?.sort, 2);
  // Moving a transfer to another account retires the old counterpart.
  const moved = corpus.steps.find(
    (item) =>
      item.command.type === "transaction.upsert" &&
      item.command.transactionId === "move" &&
      item.command.transferAccountId === "brokerage",
  )!;
  const original = corpus.steps.find(
    (item) =>
      item.command.type === "transaction.upsert" &&
      item.command.transactionId === "move" &&
      item.command.transferAccountId === "savings",
  )!;
  const retired = moved.changeSet.after.find(
    (row) =>
      row.table === "transaction" &&
      row.id === rowKey("alex", `${original.command.id}:counterpart`),
  );
  assert.ok(retired?.table === "transaction");
  assert.equal(retired.data?.removed, true);
  // Sharing a purchase with the partner writes the household's ledger.
  const market = corpus.steps.find(
    (item) =>
      item.command.type === "transaction.upsert" &&
      item.command.transactionId === "market",
  )!;
  assert.ok(
    keys(market.changeSet).includes(
      `partnerEntry ${rowKey("alex:market:market")}`,
    ),
  );
});

void test("a created row's before and a removed row's after are deleted", () => {
  const created = step("account.add").changeSet;
  assert.ok(created.before.every((row) => row.deleted && row.data === null));
  assert.ok(created.after.every((row) => !row.deleted));
  const removed = corpus.steps.find(
    (item) =>
      item.command.type === "target.set" && item.command.target === null,
  )!.changeSet;
  const target = removed.after.find((row) => row.table === "target");
  assert.deepStrictEqual([target?.deleted, target?.data], [true, null]);
  assert.ok(
    removed.before.some(
      (row) =>
        row.table === "target" &&
        row.id === rowKey("alex", "rent") &&
        !row.deleted,
    ),
  );
});

void test("a retried operation changes no rows", () => {
  const item = corpus.steps.at(-1)!;
  const { changeSet } = executeWithChanges(
    item.after,
    item.actorId,
    item.command,
    item.source,
  );
  assert.deepStrictEqual(changeSet, {
    operationId: item.command.id,
    revision: 0,
    after: [],
    before: [],
  });
});

void test("the oracle reports misses, extras, and wrong prior values", async () => {
  const { changeSetProblems } = await import("../change-set-oracle");
  const item = step("transaction.categorize");
  const { before, after, changeSet } = item;
  const without = (index: number): ChangeSet => ({
    ...changeSet,
    before: changeSet.before.filter((_, at) => at !== index),
    after: changeSet.after.filter((_, at) => at !== index),
  });
  assert.match(
    changeSetProblems(before, after, without(0)).join("\n"),
    /^missed: /m,
  );
  const unchanged = bookToRows(before).find(
    (row) => row.table === "account" && row.id === rowKey("alex", "checking"),
  );
  assert.ok(unchanged);
  assert.match(
    changeSetProblems(before, after, {
      ...changeSet,
      before: [...changeSet.before, unchanged],
      after: [...changeSet.after, unchanged],
    }).join("\n"),
    /^extra: account/m,
  );
  assert.match(
    changeSetProblems(before, after, {
      ...changeSet,
      before: changeSet.after,
    }).join("\n"),
    /^wrong before: /m,
  );
});
