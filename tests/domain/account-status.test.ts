import assert from "node:assert/strict";
import test from "node:test";
import {
  addMember,
  createBook,
  executeWithChanges,
  personalLedger,
  previewBudgetProjection,
  projectBook,
  type Book,
  type Command,
} from "../../src/domain/engine";
import { executeRevert, toRowSet } from "../../src/domain/change-sets";
import { withPeople } from "../../src/domain/people";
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
  let book: Book = createBook("alan", "Alan", "2026-09");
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

void test("excluding an account takes all its activity out of the budget, in every month, and keeps its register", () => {
  const setup = budget();
  setup.run({
    type: "transaction.upsert",
    transactionId: "september-dinner",
    accountId: "savings",
    date: "2026-09-20",
    amount: -2_000,
    payee: "Bistro",
    categoryId: "food",
    status: "posted",
  });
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
  const before = setup.view();
  assert.equal(before.cash, 139_000);
  assert.equal(before.readyToAssign, 138_000);

  setup.run({
    type: "account.status",
    accountId: "savings",
    status: "excluded",
    date: "2026-10-07",
  });

  const after = setup.view();
  assert.equal(setup.account("savings").inactive, "excluded");
  assert.equal(setup.account("savings").balance, 43_000);
  assert.equal(after.cash, 96_000);
  // Food keeps its $100.00 less Checking's $40.00, and September's dinner
  // no longer overspent it.
  assert.equal(setup.category("food")!.activity, -4_000);
  assert.equal(setup.category("food")!.available, 6_000);
  assert.equal(after.readyToAssign, 90_000);
  assert.equal(after.personalSpending, 4_000);
  assert.equal(
    projectBook(setup.book(), "alan", "2026-09").personalSpending,
    0,
  );
  assert.deepEqual(after.budget.transactions, before.budget.transactions);
  assert.deepEqual(after.budget.assignments, before.budget.assignments);
});

void test("an account linked to other records can't be excluded, and nothing is changed to make it so", () => {
  const setup = budget();
  setup.run({ type: "person.add", accountId: "mom", name: "Mom" });
  setup.run({
    type: "account.add",
    accountId: "visa",
    name: "Visa",
    kind: "credit",
    openingBalance: -10_000,
  });
  setup.run({
    type: "loan.add",
    loanId: "car",
    categoryId: "car-payment",
    name: "Car loan",
    principal: 1_000_000,
    annualRateBps: 500,
    minimumPayment: 30_000,
    variable: false,
    effectiveDate: "2026-09-01",
  });
  const savings = { accountId: "savings", status: "posted" as const };
  setup.run({
    ...savings,
    type: "transaction.upsert",
    transactionId: "to-checking",
    transferAccountId: "checking",
    date: "2026-10-02",
    amount: -1_000,
    payee: "Transfer",
  });
  setup.run({
    ...savings,
    type: "transaction.upsert",
    transactionId: "visa-payment",
    transferAccountId: "visa",
    date: "2026-10-02",
    amount: -2_000,
    payee: "Payment",
  });
  setup.run({
    ...savings,
    type: "transaction.upsert",
    transactionId: "car-payment",
    loanId: "car",
    interest: 500,
    date: "2026-10-02",
    amount: -3_000,
    payee: "Car loan",
  });
  setup.run({
    ...savings,
    type: "transaction.upsert",
    transactionId: "noodles",
    date: "2026-10-03",
    amount: -1_000,
    payee: "Noodles",
    counterpartyShare: { accountId: "mom", amount: 1_000 },
    recordedAt: "2026-10-03T12:00:00Z",
  });
  setup.run({
    ...savings,
    type: "transaction.upsert",
    transactionId: "market",
    date: "2026-10-04",
    amount: -3_000,
    payee: "Market",
    lines: [
      { lineId: "mine", categoryId: "food", amount: -2_000 },
      {
        lineId: "moms",
        categoryId: "food",
        amount: -1_000,
        counterpartyShare: { accountId: "mom", amount: 1_000 },
      },
    ],
    recordedAt: "2026-10-04T12:00:00Z",
  });
  setup.run({
    type: "counterparty.receive",
    counterpartyAccountId: "mom",
    cashAccountId: "savings",
    date: "2026-10-05",
    amount: 500,
    recordedAt: "2026-10-05T12:00:00Z",
  });
  setup.run({
    ...savings,
    type: "transaction.upsert",
    transactionId: "plain",
    date: "2026-10-05",
    amount: -700,
    payee: "Cafe",
    categoryId: "food",
  });
  // An ordinary unapproved purchase can wait for review until restoration.
  setup.run({
    ...savings,
    type: "transaction.upsert",
    transactionId: "unapproved",
    date: "2026-10-05",
    amount: -800,
    payee: "Bakery",
    categoryId: "food",
    reviewed: false,
  });
  const view = setup.view();
  const receipt = view.budget.transactions.find(
    (item) => item.kind === "reimbursement",
  )!;

  assert.deepEqual(accountStatusBlockers(view.budget, "savings", "excluded"), [
    { transactionId: "to-checking", reason: "Transfer with Checking" },
    { transactionId: "visa-payment", reason: "Card payment to Visa" },
    { transactionId: "car-payment", reason: "Payment to Car loan" },
    { transactionId: "noodles", reason: "Shared with Mom" },
    { transactionId: "market", reason: "Shared with Mom" },
    { transactionId: receipt.id, reason: "Repayment from Mom" },
  ]);
  assert.deepEqual(
    accountStatusBlockers(view.budget, "visa", "excluded").map(
      (item) => item.reason,
    ),
    ["Card payment from Savings"],
  );
  assert.deepEqual(accountStatusBlockers(view.budget, "savings", "archived"), [
    { transactionId: "unapproved", reason: "Not approved yet" },
  ]);
  const before = setup.book();
  assert.throws(
    () =>
      setup.run({
        type: "account.status",
        accountId: "savings",
        status: "excluded",
        date: "2026-10-07",
      }),
    /Resolve 6 transactions in Savings before excluding it/,
  );
  assert.equal(setup.book(), before);
});

void test("a settlement leg blocks excluding its account, and the partner can't reject it once the account is archived", () => {
  let book = withPeople(
    addMember(createBook("alan", "Alan", month), "anna", "Anna", month),
  );
  for (const actor of ["alan", "anna"])
    book = executeWithChanges(book, actor, {
      type: "account.add",
      id: `checking-${actor}`,
      accountId: "checking",
      name: "Checking",
      kind: "cash",
      openingBalance: 100_000,
    }).book;
  book = executeWithChanges(
    book,
    "alan",
    {
      type: "partner.settle",
      id: "settle",
      settlementId: "venmo",
      method: "Venmo",
      legs: [
        {
          userId: "anna",
          accountId: "checking",
          date: "2026-10-12",
          amount: -5_000,
          payee: "Venmo to Alan",
          providerId: "anna-payment",
        },
        {
          userId: "alan",
          accountId: "checking",
          date: "2026-10-12",
          amount: 5_000,
          payee: "Venmo from Anna",
          providerId: "alan-deposit",
        },
      ],
    },
    "provider",
  ).book;
  const leg = book.budgets.alan!.transactions.find(
    (item) => item.partnerSettlementId === "venmo",
  )!;
  assert.deepEqual(
    accountStatusBlockers(book.budgets.alan!, "checking", "excluded"),
    [{ transactionId: leg.id, reason: "Settlement with Partner" }],
  );
  book = executeWithChanges(book, "alan", {
    type: "transaction.approve",
    id: "approve",
    transactionIds: [leg.id],
  }).book;
  book = executeWithChanges(book, "alan", {
    type: "account.status",
    id: "archive",
    accountId: "checking",
    status: "archived",
    date: "2026-10-20",
    adjustmentId: "closing",
    adjustment: -105_000,
  }).book;

  assert.throws(
    () =>
      executeWithChanges(book, "anna", {
        type: "partner.settlement.reject",
        id: "reject",
        settlementId: "venmo",
        recordedAt: "2026-10-21T12:00:00.000Z",
      }),
    /Checking is archived, so its activity can't change. Restore it first/,
  );
});

void test("excluding can leave Ready to Assign negative without moving any money, and restoring brings every number back", () => {
  const setup = budget();
  setup.run({ type: "assign", categoryId: "food", month, amount: 130_000 });
  const before = setup.view();
  assert.equal(before.readyToAssign, 10_000);
  assert.throws(
    () =>
      setup.run({
        type: "account.status",
        accountId: "savings",
        status: "excluded",
        date: "2026-10-07",
        adjustmentId: "closing",
        adjustment: -50_000,
      }),
    /Excluding keeps the account's balance as recorded/,
  );

  setup.run({
    type: "account.status",
    accountId: "savings",
    status: "excluded",
    date: "2026-10-07",
  });
  assert.equal(setup.view().readyToAssign, -40_000);
  assert.deepEqual(setup.view().budget.assignments, before.budget.assignments);
  assert.equal(setup.category("food")!.available, 136_000);

  setup.run({
    type: "account.status",
    accountId: "savings",
    status: "active",
    date: "2026-10-08",
  });
  const restored = setup.view();
  assert.equal(restored.readyToAssign, before.readyToAssign);
  assert.equal(restored.cash, before.cash);
  assert.deepEqual(restored.categories, before.categories);
  assert.deepEqual(restored.accounts, before.accounts);
});

// Visa came with $100.00 of debt and paid a $30.00 dinner from Food, which
// moved $30.00 into its payment category.
function withVisa() {
  const setup = budget();
  setup.run({
    type: "account.add",
    accountId: "visa",
    name: "Visa",
    kind: "credit",
    openingBalance: -10_000,
  });
  setup.run({
    type: "transaction.upsert",
    transactionId: "visa-dinner",
    accountId: "visa",
    date: "2026-10-04",
    amount: -3_000,
    payee: "Bistro",
    categoryId: "food",
    status: "posted",
  });
  return setup;
}

void test("excluding a card gives its purchases' money back to their categories and leaves its debt out of the budget", () => {
  const setup = withVisa();
  const before = setup.view();
  assert.equal(setup.category("food")!.available, 3_000);
  assert.equal(setup.category("card:visa")!.available, 3_000);
  assert.equal(setup.account("visa").shortfall, 10_000);

  setup.run({
    type: "account.status",
    accountId: "visa",
    status: "excluded",
    date: "2026-10-07",
  });

  assert.equal(setup.category("food")!.available, 6_000);
  assert.equal(setup.category("food")!.activity, -4_000);
  assert.equal(setup.account("visa").balance, -13_000);
  assert.equal(setup.account("visa").shortfall, 0);
  assert.equal(setup.account("visa").reserve, 0);
  assert.equal(setup.view().readyToAssign, before.readyToAssign);
  assert.equal(setup.view().personalSpending, 4_000);
});

void test("an inactive card's payment target pauses and asks for nothing until the card is restored", () => {
  const setup = withVisa();
  setup.run({
    type: "target.set",
    categoryId: "card:visa",
    target: {
      cadence: "card-monthly",
      behavior: "contribution",
      amount: 5_000,
      startMonth: month,
    },
  });
  const active = setup.category("card:visa")!.targetProgress!;
  assert.equal(active.needed, 5_000);
  const costToBeMe = setup.view().costToBeMe;

  setup.run({
    type: "account.status",
    accountId: "visa",
    status: "archived",
    date: "2026-10-07",
    adjustmentId: "closing",
    adjustment: 13_000,
  });

  const paused = setup.category("card:visa")!;
  assert.equal(paused.available, 3_000);
  assert.deepEqual(paused.targetProgress, {
    needed: 0,
    required: 0,
    funded: 3_000,
    total: 0,
    snoozed: false,
    paused: true,
    monthsRemaining: 0,
  });
  assert.equal(setup.view().costToBeMe, costToBeMe - active.needed);
  assert.equal(
    setup.view().budget.categories.find((item) => item.id === "card:visa")!
      .target!.cadence,
    "card-monthly",
  );

  setup.run({
    type: "account.status",
    accountId: "visa",
    status: "active",
    date: "2026-10-08",
  });
  assert.deepEqual(setup.category("card:visa")!.targetProgress, active);
});

void test("the plan leaves out an inactive card's payment category once it's empty, and keeps one that still holds money", () => {
  const setup = withVisa();
  setup.run({
    type: "account.status",
    accountId: "visa",
    status: "excluded",
    date: "2026-10-07",
  });
  assert.equal(setup.category("card:visa"), undefined);
  assert.ok(
    setup.view().budget.categories.some((item) => item.id === "card:visa"),
  );
  assert.equal(
    projectBook(setup.book(), "alan", "2026-09").categories.find(
      (item) => item.id === "card:visa",
    ),
    undefined,
  );

  const funded = withVisa();
  funded.run({ type: "assign", categoryId: "card:visa", month, amount: 1_000 });
  funded.run({
    type: "account.status",
    accountId: "visa",
    status: "excluded",
    date: "2026-10-07",
  });
  assert.equal(funded.category("card:visa")!.available, 1_000);
});

void test("archiving a card can move what its payment category holds, exactly as much as it holds, to a category or Ready to Assign", () => {
  const archive = (
    setup: ReturnType<typeof withVisa>,
    movePayment: { amount: number; toCategoryId: string | null },
  ) =>
    setup.run({
      type: "account.status",
      accountId: "visa",
      status: "archived",
      date: "2026-10-07",
      adjustmentId: "closing",
      adjustment: 13_000,
      movePayment,
    });
  const refused = withVisa();
  refused.run({ type: "category.add", categoryId: "fun", name: "Fun" });
  for (const [move, message] of [
    [{ amount: 2_000, toCategoryId: null }, /Visa payment now holds \$30\.00/],
    [{ amount: 3_000, toCategoryId: "card:visa" }, /Choose another category/],
    [{ amount: 3_000, toCategoryId: "nowhere" }, /Category access denied/],
  ] as const)
    assert.throws(() => archive(refused, move), message);
  assert.throws(
    () =>
      refused.run({
        type: "account.status",
        accountId: "savings",
        status: "archived",
        date: "2026-10-07",
        adjustmentId: "closing",
        adjustment: -50_000,
        movePayment: { amount: 3_000, toCategoryId: null },
      }),
    /Only a credit card has a payment category to move/,
  );

  const toReady = withVisa();
  const before = toReady.view().readyToAssign;
  archive(toReady, { amount: 3_000, toCategoryId: null });
  assert.equal(toReady.category("card:visa"), undefined);
  assert.equal(toReady.view().readyToAssign, before + 3_000);

  const toFood = withVisa();
  archive(toFood, { amount: 3_000, toCategoryId: "food" });
  assert.equal(toFood.category("food")!.available, 6_000);
  assert.equal(toFood.view().readyToAssign, before);

  toFood.run({
    type: "account.status",
    accountId: "visa",
    status: "active",
    date: "2026-10-08",
  });
  assert.equal(toFood.category("card:visa")!.available, 0);
  assert.equal(toFood.category("food")!.available, 6_000);
});

void test("excluding a card moves what its payment category holds once its purchases no longer count", () => {
  const setup = withVisa();
  setup.run({ type: "assign", categoryId: "card:visa", month, amount: 1_000 });
  const exclude = (amount: number) =>
    setup.run({
      type: "account.status",
      accountId: "visa",
      status: "excluded",
      date: "2026-10-07",
      movePayment: { amount, toCategoryId: null },
    });
  assert.throws(() => exclude(4_000), /Visa payment now holds \$10\.00/);
  const before = setup.view().readyToAssign;

  exclude(1_000);

  assert.equal(setup.category("card:visa"), undefined);
  assert.equal(setup.view().readyToAssign, before + 1_000);
});

void test("a budget view previews each status change exactly as it runs", () => {
  const commands: Extract<Command, { type: "account.status" }>[] = [
    {
      type: "account.status",
      id: "archive-visa",
      accountId: "visa",
      status: "archived",
      date: "2026-10-07",
      adjustmentId: "closing",
      adjustment: 13_000,
      movePayment: { amount: 3_000, toCategoryId: "food" },
    },
    {
      type: "account.status",
      id: "exclude-savings",
      accountId: "savings",
      status: "excluded",
      date: "2026-10-07",
    },
  ];
  for (const command of commands) {
    const setup = withVisa();
    const ledger = personalLedger(setup.book(), "alan");
    const preview = previewBudgetProjection(ledger, command);
    const ran = projectBook(
      executeWithChanges(setup.book(), "alan", command).book,
      "alan",
      month,
    );
    assert.deepEqual(preview, ran, command.id);
    assert.throws(
      () =>
        previewBudgetProjection(ledger, {
          ...command,
          date: "2026-10-08",
          ...(command.status === "archived" ? { adjustment: 12_000 } : {}),
          ...(command.status === "excluded"
            ? { adjustmentId: "closing", adjustment: -50_000 }
            : {}),
        }),
      /now holds|keeps the account's balance/,
    );
  }
});

void test("a closing adjustment can be dated to the last statement while the payment money moves this month", () => {
  const setup = budget();
  setup.run({
    type: "account.add",
    accountId: "card",
    name: "Old card",
    kind: "credit",
    date: "2026-09-01",
    openingBalance: -7_500,
  });
  setup.run({ type: "assign", categoryId: "card:card", month, amount: 2_500 });
  setup.run({
    type: "account.status",
    status: "archived",
    accountId: "card",
    date: "2026-10-07",
    adjustmentDate: "2026-09-30",
    adjustmentId: "closing",
    adjustment: 7_500,
    movePayment: { amount: 2_500, toCategoryId: "food" },
  });
  const september = projectBook(setup.book(), "alan", "2026-09");
  assert.equal(
    september.accounts.find((item) => item.id === "card")!.balance,
    0,
  );
  assert.equal(
    september.categories.find((item) => item.id === "food")!.available,
    0,
  );
  assert.equal(setup.category("food")!.available, 8_500);
  assert.equal(setup.category("card:card"), undefined);
});

void test("the closing adjustment must follow recorded activity and cannot be in the future", () => {
  const setup = budget();
  const archive = (adjustmentDate: string) =>
    setup.run({
      type: "account.status",
      status: "archived",
      accountId: "checking",
      date: "2026-10-07",
      adjustmentDate,
      adjustmentId: "closing",
      adjustment: -96_000,
    });
  assert.throws(() => archive("2026-10-04"), /last transaction/);
  assert.throws(() => archive("2026-10-08"), /future/);
  archive("2026-10-05");
  assert.equal(setup.account("checking").balance, 0);
});

void test("a pending entry cleared by hand no longer holds up archiving", () => {
  const setup = budget();
  setup.run({
    type: "transaction.upsert",
    transactionId: "final",
    accountId: "savings",
    date: "2026-10-06",
    amount: -50_000,
    payee: "Final withdrawal",
    categoryId: "food",
    status: "pending",
    cleared: true,
    reviewed: true,
  });
  setup.run({
    type: "account.status",
    accountId: "savings",
    date: "2026-10-07",
    status: "archived",
  });
  assert.equal(setup.account("savings").inactive, "archived");
});

void test("undoing a restore cannot silently archive a new balance", () => {
  const setup = budget();
  setup.run({
    type: "account.status",
    accountId: "savings",
    date: "2026-10-07",
    status: "archived",
    adjustmentId: "closing",
    adjustment: -50_000,
  });
  setup.run({
    type: "account.status",
    accountId: "savings",
    date: "2026-10-08",
    status: "active",
  });
  setup.run({
    type: "transaction.upsert",
    accountId: "savings",
    transactionId: "interest",
    date: "2026-10-09",
    payee: "Interest",
    amount: 125,
    status: "posted",
  });
  assert.throws(() => setup.undo(2), /balance|holds/);
  assert.equal(setup.account("savings").inactive, undefined);
  assert.equal(setup.account("savings").balance, 125);
});

void test("undoing a restore cannot exclude a transfer recorded since restoration", () => {
  const setup = budget();
  setup.run({
    type: "account.status",
    accountId: "savings",
    date: "2026-10-07",
    status: "excluded",
  });
  setup.run({
    type: "account.status",
    accountId: "savings",
    date: "2026-10-08",
    status: "active",
  });
  setup.run({
    type: "transaction.upsert",
    accountId: "savings",
    transferAccountId: "checking",
    transactionId: "new-transfer",
    date: "2026-10-09",
    payee: "Transfer",
    amount: -500,
    status: "posted",
  });
  assert.throws(() => setup.undo(2), /Resolve 1 transaction in Savings/);
  assert.equal(setup.account("savings").inactive, undefined);
});
