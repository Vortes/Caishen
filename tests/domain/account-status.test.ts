import assert from "node:assert/strict";
import test from "node:test";
import {
  createBook,
  executeWithChanges,
  projectBook,
  type Book,
  type Command,
} from "../../src/domain/engine";
import { executeRevert, toRowSet } from "../../src/domain/change-sets";
import { bookToRows, type ChangeSet } from "../../src/domain/rows";
import { accountStatusBlockers } from "../../src/domain/account-status";
import {
  classifyRegisterEntry,
  directEntryAccounts,
} from "../../src/domain/register-entry";

const month = "2026-10";
type WithoutId<T> = T extends { id: string } ? Omit<T, "id"> : never;

// Alan's budget: Checking opens with $1,000.00 and Savings with $500.00,
// all cleared. Food holds $100.00 and a cleared $40.00 grocery run came out
// of Checking.
function budget() {
  let book: Book = createBook("alan", "Alan", month);
  let sequence = 0;
  const changeSets: ChangeSet[] = [];
  const run = (command: WithoutId<Command>) => {
    const result = executeWithChanges(book, "alan", {
      ...command,
      id: `operation-${++sequence}`,
    });
    book = result.book;
    changeSets.push(result.changeSet);
    return book;
  };
  // Undoes the operation that ran the given number of operations ago.
  const undo = (ago: number) => {
    const target = changeSets.at(-ago)!;
    const reverted = executeRevert(
      toRowSet(bookToRows(book)),
      {
        type: "revert",
        id: `undo-${target.operationId}`,
        targetOperationId: target.operationId,
      },
      target,
    );
    book = reverted.book as Book;
    changeSets.push(reverted.changeSet);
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
    openingBalance: 50_000,
  });
  run({ type: "category.add", categoryId: "food", name: "Food" });
  run({ type: "assign", categoryId: "food", month, amount: 10_000 });
  run({
    type: "transaction.upsert",
    transactionId: "groceries",
    accountId: "checking",
    date: "2026-10-05",
    amount: -4_000,
    payee: "Grocer",
    categoryId: "food",
    status: "posted",
  });
  const view = () => projectBook(book, "alan", month);
  return {
    run,
    undo,
    view,
    book: () => book,
    account: (id: string) => view().accounts.find((item) => item.id === id)!,
    category: (id: string) => view().categories.find((item) => item.id === id),
  };
}

void test("archiving an emptied account keeps its history and its spending", () => {
  const setup = budget();
  setup.run({
    type: "transaction.upsert",
    transactionId: "move-out",
    accountId: "savings",
    transferAccountId: "checking",
    date: "2026-10-06",
    amount: -50_000,
    payee: "Transfer",
    status: "posted",
  });
  const before = setup.view();

  setup.run({
    type: "account.status",
    accountId: "savings",
    status: "archived",
    date: "2026-10-07",
  });

  const after = setup.view();
  assert.equal(setup.account("savings").inactive, "archived");
  assert.equal(
    after.budget.accounts.find((item) => item.id === "savings")!.inactive,
    "archived",
  );
  assert.deepEqual(
    after.budget.transactions.filter((item) => item.accountId === "savings"),
    before.budget.transactions.filter((item) => item.accountId === "savings"),
  );
  assert.equal(after.readyToAssign, before.readyToAssign);
  assert.equal(after.cash, 146_000);
  assert.equal(setup.category("food")!.activity, -4_000);
  assert.equal(after.personalSpending, 4_000);
});

void test("archiving an account with money in it takes an adjustment the user asked for, of exactly its balance", () => {
  const setup = budget();
  const archive = (extra: object) =>
    setup.run({
      type: "account.status",
      accountId: "savings",
      status: "archived",
      date: "2026-10-07",
      ...extra,
    });
  assert.throws(() => archive({}), /Savings still holds \$500\.00/);
  assert.throws(
    () => archive({ adjustmentId: "closing", adjustment: -40_000 }),
    /Savings now holds \$500\.00/,
  );
  assert.throws(() => archive({ adjustment: -50_000 }), /adjustment/i);
  assert.equal(setup.account("savings").inactive, undefined);
  const before = setup.view();

  archive({ adjustmentId: "closing", adjustment: -50_000 });

  const adjustment = setup
    .view()
    .budget.transactions.find((item) => item.id === "closing")!;
  assert.equal(adjustment.accountId, "savings");
  assert.equal(adjustment.amount, -50_000);
  assert.equal(adjustment.date, "2026-10-07");
  assert.equal(adjustment.kind, "adjustment");
  assert.equal(adjustment.cleared, true);
  assert.equal(setup.account("savings").balance, 0);
  assert.equal(setup.account("savings").inactive, "archived");
  assert.equal(setup.view().readyToAssign, before.readyToAssign - 50_000);
});

void test("an emptied account archives without an adjustment, and refuses one", () => {
  const setup = budget();
  setup.run({
    type: "transaction.upsert",
    transactionId: "move-out",
    accountId: "savings",
    transferAccountId: "checking",
    date: "2026-10-06",
    amount: -50_000,
    payee: "Transfer",
    status: "posted",
  });
  assert.throws(
    () =>
      setup.run({
        type: "account.status",
        accountId: "savings",
        status: "archived",
        date: "2026-10-07",
        adjustmentId: "closing",
        adjustment: 100,
      }),
    /Savings now holds \$0\.00/,
  );
});

void test("activity the bank hasn't finished, or the user hasn't approved, blocks archiving until it's resolved", () => {
  const setup = budget();
  setup.run({
    type: "transaction.upsert",
    transactionId: "dinner",
    accountId: "savings",
    date: "2026-10-06",
    amount: -2_500,
    payee: "Bistro",
    categoryId: "food",
    status: "pending",
  });
  setup.run({
    type: "transaction.upsert",
    transactionId: "cheque",
    accountId: "savings",
    date: "2026-10-06",
    amount: -1_000,
    payee: "Plumber",
    categoryId: "food",
    status: "posted",
    cleared: false,
  });
  setup.run({
    type: "transaction.upsert",
    transactionId: "interest",
    accountId: "savings",
    date: "2026-10-06",
    amount: 300,
    payee: "Bank interest",
    status: "posted",
    reviewed: false,
  });

  assert.deepEqual(
    accountStatusBlockers(setup.view().budget, "savings", "archived"),
    [
      { transactionId: "dinner", reason: "Still pending at the bank" },
      { transactionId: "cheque", reason: "Not cleared yet" },
      { transactionId: "interest", reason: "Not approved yet" },
    ],
  );
  assert.deepEqual(
    accountStatusBlockers(setup.view().budget, "checking", "archived"),
    [],
  );
  assert.throws(
    () =>
      setup.run({
        type: "account.status",
        accountId: "savings",
        status: "archived",
        date: "2026-10-07",
        adjustmentId: "closing",
        adjustment: -46_800,
      }),
    /Resolve 3 transactions in Savings before archiving it/,
  );

  setup.run({ type: "transaction.remove", transactionId: "dinner" });
  setup.run({
    type: "transaction.upsert",
    transactionId: "cheque",
    accountId: "savings",
    date: "2026-10-06",
    amount: -1_000,
    payee: "Plumber",
    categoryId: "food",
    status: "posted",
    cleared: true,
  });
  setup.run({ type: "transaction.approve", transactionIds: ["interest"] });
  setup.run({
    type: "account.status",
    accountId: "savings",
    status: "archived",
    date: "2026-10-07",
    adjustmentId: "closing",
    adjustment: -49_300,
  });
  assert.equal(setup.account("savings").inactive, "archived");
});

void test("only cash, credit card and tracking accounts are archived, excluded or restored", () => {
  const setup = budget();
  setup.run({ type: "person.add", accountId: "mom", name: "Mom" });
  for (const status of ["archived", "excluded", "active"] as const)
    assert.throws(
      () =>
        setup.run({
          type: "account.status",
          accountId: "mom",
          status,
          date: "2026-10-07",
        }),
      /Only cash, credit card and tracking accounts can be archived or excluded/,
    );
  setup.run({
    type: "loan.add",
    loanId: "car",
    categoryId: "car-payment",
    name: "Car loan",
    principal: 1_000_000,
    annualRateBps: 500,
    minimumPayment: 30_000,
    variable: false,
    effectiveDate: "2026-10-01",
  });
  assert.throws(
    () =>
      setup.run({
        type: "account.status",
        accountId: "car",
        status: "archived",
        date: "2026-10-07",
      }),
    /Account access denied/,
  );
});

void test("restoring an archived account brings it back as it was, keeping the closing adjustment", () => {
  const setup = budget();
  const status = (extra: object) =>
    setup.run({
      type: "account.status",
      accountId: "savings",
      date: "2026-10-07",
      ...extra,
    } as WithoutId<Command>);
  assert.throws(
    () => status({ status: "active" }),
    /Savings is already active/,
  );
  status({
    status: "archived",
    adjustmentId: "closing",
    adjustment: -50_000,
  });
  assert.throws(
    () => status({ status: "archived" }),
    /Savings is already archived/,
  );
  assert.throws(
    () => status({ status: "excluded" }),
    /Restore Savings before excluding it/,
  );
  assert.throws(
    () =>
      status({ status: "active", adjustmentId: "reopen", adjustment: 50_000 }),
    /Restoring an account changes nothing else/,
  );
  const archived = setup.view();

  status({ status: "active" });

  const restored = setup.view();
  assert.equal(setup.account("savings").inactive, undefined);
  assert.equal(
    "inactive" in
      restored.budget.accounts.find((item) => item.id === "savings")!,
    false,
  );
  assert.equal(setup.account("savings").balance, 0);
  assert.equal(restored.readyToAssign, archived.readyToAssign);
  assert.ok(restored.budget.transactions.some((item) => item.id === "closing"));
});

// Savings paid a $50.00 dinner from Food, sent the rest to Checking, and
// was archived.
function archivedSavings() {
  const setup = budget();
  setup.run({
    type: "transaction.upsert",
    transactionId: "savings-dinner",
    accountId: "savings",
    date: "2026-10-03",
    amount: -5_000,
    payee: "Bistro",
    categoryId: "food",
    status: "posted",
  });
  setup.run({
    type: "transaction.upsert",
    transactionId: "move-out",
    accountId: "savings",
    transferAccountId: "checking",
    date: "2026-10-06",
    amount: -45_000,
    payee: "Transfer",
    status: "posted",
  });
  setup.run({
    type: "account.status",
    accountId: "savings",
    status: "archived",
    date: "2026-10-07",
  });
  return setup;
}

void test("an archived account takes no new activity and none of its records change, even through another account", () => {
  const setup = archivedSavings();
  const counterpart = setup
    .view()
    .budget.transactions.find(
      (item) => item.accountId === "checking" && item.kind === "transfer",
    )!;
  const attempts: [string, WithoutId<Command>][] = [
    [
      "new activity",
      {
        type: "transaction.upsert",
        transactionId: "late",
        accountId: "savings",
        date: "2026-10-08",
        amount: -1_000,
        payee: "Late fee",
        categoryId: "food",
        status: "posted",
      },
    ],
    [
      "an edit",
      {
        type: "transaction.upsert",
        transactionId: "savings-dinner",
        accountId: "savings",
        date: "2026-10-03",
        amount: -6_000,
        payee: "Bistro",
        categoryId: "food",
        status: "posted",
      },
    ],
    [
      "a removal",
      { type: "transaction.remove", transactionId: "savings-dinner" },
    ],
    [
      "a category change",
      {
        type: "transaction.categorize",
        transactionId: "savings-dinner",
        categoryId: "fun",
      },
    ],
    [
      "a transfer into it",
      {
        type: "transaction.upsert",
        transactionId: "move-in",
        accountId: "checking",
        transferAccountId: "savings",
        date: "2026-10-08",
        amount: -1_000,
        payee: "Transfer",
        status: "posted",
      },
    ],
    [
      "an edit to the transfer's other side",
      {
        type: "transaction.upsert",
        transactionId: counterpart.id,
        revision: counterpart.revision + 1,
        accountId: "checking",
        transferAccountId: "savings",
        date: "2026-10-06",
        amount: 40_000,
        payee: "Transfer",
        status: "posted",
      },
    ],
    [
      "a reconciliation",
      {
        type: "account.reconcile",
        accountId: "savings",
        date: "2026-10-08",
        balance: 0,
      },
    ],
    [
      "moving a deleted category's history",
      { type: "category.delete", categoryId: "food", moveTo: "fun" },
    ],
  ];
  setup.run({ type: "category.add", categoryId: "fun", name: "Fun" });
  const before = setup.book();
  for (const [name, command] of attempts)
    assert.throws(
      () => setup.run(command),
      /Savings is archived, so its activity can't change. Restore it first/,
      name,
    );
  assert.equal(setup.book(), before);
});

void test("the register offers nothing to do with an archived account's records, and entry pickers leave it out", () => {
  const setup = archivedSavings();
  const view = setup.view();
  const entry = (id: string) =>
    classifyRegisterEntry(
      view.budget,
      view.budget.transactions.find((item) => item.id === id)!,
    ).capabilities;
  const transferSide = view.budget.transactions.find(
    (item) => item.accountId === "checking" && item.kind === "transfer",
  )!;
  const readOnly = {
    ok: false,
    reason:
      "Savings is archived, so its activity can't change. Restore it first",
  };
  for (const capabilities of [
    entry("savings-dinner"),
    entry(transferSide.id),
  ]) {
    assert.deepEqual(capabilities.edit, readOnly);
    assert.deepEqual(capabilities.remove, readOnly);
    assert.deepEqual(capabilities.categorize, readOnly);
    assert.deepEqual(capabilities.reject, readOnly);
    assert.deepEqual(capabilities.repay, readOnly);
    assert.deepEqual(capabilities.share, { mode: "none" });
  }
  assert.equal(entry("groceries").edit.ok, true);
  assert.deepEqual(
    directEntryAccounts(view.accounts).map((account) => account.id),
    ["checking"],
  );
});

void test("undo never rewrites an archived account's records, but can undo the archiving", () => {
  const setup = budget();
  setup.run({
    type: "transaction.upsert",
    transactionId: "savings-dinner",
    accountId: "savings",
    date: "2026-10-03",
    amount: -5_000,
    payee: "Bistro",
    categoryId: "food",
    status: "posted",
  });
  setup.run({
    type: "account.status",
    accountId: "savings",
    status: "archived",
    date: "2026-10-07",
    adjustmentId: "closing",
    adjustment: -45_000,
  });

  assert.throws(
    () => setup.undo(2),
    /Savings is archived, so its activity can't change. Restore it first/,
  );

  setup.undo(1);
  assert.equal(setup.account("savings").inactive, undefined);
  assert.equal(setup.account("savings").balance, 45_000);
  assert.ok(
    !setup.view().budget.transactions.some((item) => item.id === "closing"),
  );
});
