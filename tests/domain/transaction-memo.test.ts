import assert from "node:assert/strict";
import test from "node:test";
import type { CommandInput } from "./fixtures/command";
import {
  createBook,
  execute,
  projectBook,
  type Book,
} from "../../src/domain/engine";
import { sharedDinner } from "./fixtures/paired-book";
import { ZodError } from "zod";

const month = "2026-10";

function budget() {
  let book: Book = createBook("owner", "Memos", month);
  let sequence = 0;
  const run = (command: CommandInput) => {
    book = execute(book, "owner", { ...command, id: `op-${++sequence}` });
    return book;
  };
  run({
    type: "account.add",
    accountId: "checking",
    name: "Checking",
    kind: "cash",
    openingBalance: 100_000,
  });
  run({
    type: "account.add",
    accountId: "savings",
    name: "Savings",
    kind: "cash",
    openingBalance: 0,
  });
  run({ type: "category.add", categoryId: "groceries", name: "Groceries" });
  const transaction = (id: string) =>
    projectBook(book, "owner", month).budget.transactions.find(
      (item) => item.id === id,
    )!;
  return { run, transaction };
}

const grocer = {
  type: "transaction.upsert",
  transactionId: "grocer",
  accountId: "checking",
  date: "2026-10-04",
  payee: "Corner Grocer",
  amount: -4_210,
  categoryId: "groceries",
} as const;

void test("a memo saves with its transaction and stays when an edit leaves it out", () => {
  const f = budget();
  f.run({ ...grocer, memo: "  Snacks for Maya’s birthday  " });
  assert.equal(f.transaction("grocer").memo, "Snacks for Maya’s birthday");

  f.run({ ...grocer, amount: -5_000 });
  assert.equal(f.transaction("grocer").amount, -5_000);
  assert.equal(f.transaction("grocer").memo, "Snacks for Maya’s birthday");
});

void test("an empty memo clears it", () => {
  const f = budget();
  f.run({ ...grocer, memo: "Snacks" });
  f.run({ ...grocer, memo: "   " });
  assert.equal(f.transaction("grocer").memo, undefined);
});

void test("a memo longer than 500 characters is refused", () => {
  const f = budget();
  f.run({ ...grocer, memo: "a".repeat(500) });
  assert.equal(f.transaction("grocer").memo, "a".repeat(500));
  assert.throws(
    () => f.run({ ...grocer, memo: "a".repeat(501) }),
    (error) => {
      assert.ok(error instanceof ZodError);
      const [issue] = error.issues;
      assert.equal(issue?.code, "too_big");
      assert.deepEqual(issue.path, ["memo"]);
      assert.equal(issue.maximum, 500);
      return true;
    },
  );
  assert.equal(f.transaction("grocer").memo, "a".repeat(500));
});

void test("a transfer's memo is written to both sides", () => {
  const f = budget();
  const book = f.run({
    type: "transaction.upsert",
    transactionId: "move",
    accountId: "checking",
    transferAccountId: "savings",
    date: "2026-10-05",
    payee: "Transfer",
    amount: -20_000,
    memo: "Emergency fund",
  });
  const sides = projectBook(book, "owner", month).budget.transactions.filter(
    (item) => !item.removed && item.kind === "transfer",
  );
  assert.deepEqual(sides.map((item) => [item.accountId, item.memo]).sort(), [
    ["checking", "Emergency fund"],
    ["savings", "Emergency fund"],
  ]);

  // Editing from the other side rewrites both.
  const other = sides.find((item) => item.accountId === "savings")!;
  f.run({
    type: "transaction.upsert",
    transactionId: other.id,
    accountId: "savings",
    transferAccountId: "checking",
    date: other.date,
    payee: other.payee,
    amount: other.amount,
    revision: other.revision + 1,
    memo: "Rainy day fund",
  });
  assert.equal(f.transaction("move").memo, "Rainy day fund");
  assert.equal(f.transaction(other.id).memo, "Rainy day fund");
});

void test("merging a duplicate keeps its memo when the kept transaction has none", () => {
  const f = budget();
  f.run({ ...grocer, transactionId: "typed", memo: "Snacks for the party" });
  f.run({ ...grocer, transactionId: "imported" });
  f.run({
    type: "transaction.merge",
    transactionId: "imported",
    duplicateId: "typed",
  });
  assert.equal(f.transaction("imported").memo, "Snacks for the party");
});

void test("merging keeps the kept transaction's own memo", () => {
  const f = budget();
  f.run({ ...grocer, transactionId: "typed", memo: "Typed memo" });
  f.run({ ...grocer, transactionId: "imported", memo: "Kept memo" });
  f.run({
    type: "transaction.merge",
    transactionId: "imported",
    duplicateId: "typed",
  });
  assert.equal(f.transaction("imported").memo, "Kept memo");
});

function dinnerWithMemo() {
  const pair = sharedDinner({ memo: "Sam’s farewell dinner" });
  const { run, entryId } = pair;
  return {
    run,
    entryId,
    row: (viewerId: string) =>
      projectBook(pair.book, viewerId, month).partnerLedger.find(
        (item) => item.id === entryId,
      )!,
    dinner: () =>
      projectBook(pair.book, "anna", month).budget.transactions.find(
        (item) => item.id === "dinner",
      )!,
  };
}

void test("both partners see the memo on a shared purchase", () => {
  const household = dinnerWithMemo();
  assert.equal(household.row("anna").memo, "Sam’s farewell dinner");
  assert.equal(household.row("alan").memo, "Sam’s farewell dinner");
});

void test("the partner who didn't pay can change a shared purchase's memo", () => {
  const household = dinnerWithMemo();
  household.run("alan", {
    type: "partner.edit",
    entryId: household.entryId,
    memo: "Sam’s farewell, split with Anna",
    recordedAt: "2026-10-13T12:00:00Z",
  });
  assert.equal(household.dinner().memo, "Sam’s farewell, split with Anna");
  assert.equal(household.row("alan").memo, "Sam’s farewell, split with Anna");
  assert.deepEqual(household.row("alan").history.at(-1)?.changes, [
    {
      field: "memo",
      previous: "Sam’s farewell dinner",
      next: "Sam’s farewell, split with Anna",
    },
  ]);

  household.run("alan", {
    type: "partner.edit",
    entryId: household.entryId,
    memo: "",
    recordedAt: "2026-10-13T13:00:00Z",
  });
  assert.equal(household.dinner().memo, undefined);
  assert.equal(household.row("anna").memo, undefined);
});
