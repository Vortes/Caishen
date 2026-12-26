import assert from "node:assert/strict";
import test from "node:test";
import type { CommandInput } from "./fixtures/command";
import {
  AccountingError,
  addMember,
  budgetSchema,
  createBook,
  execute,
  projectBook,
  type Book,
} from "../../src/domain/engine";
import { withPeople } from "../../src/domain/people";
import { envelopeOf, personId, withPerson } from "./fixtures/people";

const month = "2026-11";

// Alan has $1,000 in checking and a Sapphire card. Mom owes $300 for a
// dinner he put on the card.
function momOwes() {
  let book = withPerson(
    withPeople(createBook("alan", "Alan", month)),
    "alan",
    "Mom",
  );
  let sequence = 0;
  const run = (command: CommandInput) => {
    book = execute(book, "alan", {
      ...command,
      id: `operation-${++sequence}`,
    });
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
    accountId: "sapphire",
    name: "Sapphire",
    kind: "credit",
    openingBalance: 0,
  });
  run({
    type: "transaction.upsert",
    transactionId: "dinner",
    accountId: "sapphire",
    date: `${month}-01`,
    amount: -30_000,
    payee: "Dinner",
    counterpartyShare: { accountId: personId("Mom"), amount: 30_000 },
    recordedAt: `${month}-01T12:00:00Z`,
  });
  return {
    run,
    get book(): Book {
      return book;
    },
    view: () => projectBook(book, "alan", month),
  };
}

// The bank brought in Mom's $300 payment to the card as a statement credit.
function momPaysTheCard() {
  const budget = momOwes();
  budget.run({
    type: "transaction.upsert",
    transactionId: "payment",
    accountId: "sapphire",
    date: `${month}-02`,
    amount: 30_000,
    payee: "Payment Thank You",
    providerId: "plaid:payment",
    recordedAt: `${month}-02T12:00:00Z`,
  });
  return budget;
}

const numbers = (view: ReturnType<typeof projectBook>) => ({
  mom: view.accounts.find((item) => item.id === personId("Mom"))!.balance,
  envelope: view.categories.find((item) => item.id === envelopeOf("Mom"))!
    .available,
  card: view.accounts.find((item) => item.id === "sapphire")!.balance,
  readyToAssign: view.readyToAssign,
});

void test("Mom's payment to the card, brought in as a statement credit, becomes her repayment", () => {
  const budget = momPaysTheCard();
  // As a statement credit, her money lands in Ready to Assign while she
  // still owes it.
  assert.deepEqual(numbers(budget.view()), {
    mom: 30_000,
    envelope: -30_000,
    card: 0,
    readyToAssign: 130_000,
  });

  budget.run({
    type: "transaction.repayment",
    transactionId: "payment",
    counterpartyAccountId: personId("Mom"),
  });

  assert.deepEqual(numbers(budget.view()), {
    mom: 0,
    envelope: 0,
    card: 0,
    readyToAssign: 100_000,
  });
  const payment = budget.book.budgets.alan!.transactions.find(
    (item) => item.id === "payment",
  )!;
  assert.deepEqual(
    {
      kind: payment.kind,
      from: payment.linkedCounterpartyAccountId,
      payee: payment.payee,
      providerId: payment.providerId,
      reviewed: payment.reviewed,
    },
    {
      kind: "reimbursement",
      from: personId("Mom"),
      payee: "Payment Thank You",
      providerId: "plaid:payment",
      reviewed: true,
    },
  );
});

void test("a repayment onto a card reads back from storage", () => {
  const budget = momPaysTheCard();
  budget.run({
    type: "transaction.repayment",
    transactionId: "payment",
    counterpartyAccountId: personId("Mom"),
  });

  const stored = budgetSchema.parse(
    JSON.parse(JSON.stringify(budget.book.budgets.alan)),
  );
  const payment = stored.transactions.find(({ id }) => id === "payment")!;
  assert.equal(payment.kind, "reimbursement");
  assert.equal(payment.linkedCounterpartyAccountId, personId("Mom"));
  assert.equal(payment.providerId, "plaid:payment");
  assert.equal(payment.amount, 30_000);
});

void test("saying nobody paid it makes Mom's repayment a statement credit again", () => {
  const budget = momPaysTheCard();
  const before = numbers(budget.view());
  budget.run({
    type: "transaction.repayment",
    transactionId: "payment",
    counterpartyAccountId: personId("Mom"),
  });
  budget.run({
    type: "transaction.repayment",
    transactionId: "payment",
    counterpartyAccountId: null,
  });

  assert.deepEqual(numbers(budget.view()), before);
  const payment = budget.book.budgets.alan!.transactions.find(
    (item) => item.id === "payment",
  )!;
  assert.equal(payment.kind, "statement-credit");
  assert.equal("linkedCounterpartyAccountId" in payment, false);
});

void test("a deposit into checking from Mom becomes her repayment, and a wrong match goes back to Ready to Assign", () => {
  const budget = momOwes();
  budget.run({
    type: "transaction.upsert",
    transactionId: "zelle",
    accountId: "checking",
    date: `${month}-03`,
    amount: 10_000,
    payee: "Zelle from J. Doe",
    recordedAt: `${month}-03T12:00:00Z`,
  });
  assert.equal(budget.view().readyToAssign, 110_000);

  budget.run({
    type: "transaction.repayment",
    transactionId: "zelle",
    counterpartyAccountId: personId("Mom"),
  });
  // Her money sets aside part of what the card owes for her dinner.
  assert.deepEqual(numbers(budget.view()), {
    mom: 20_000,
    envelope: -20_000,
    card: -30_000,
    readyToAssign: 100_000,
  });
  assert.equal(
    budget.view().accounts.find((item) => item.id === "sapphire")!.reserve,
    10_000,
  );

  budget.run({
    type: "transaction.repayment",
    transactionId: "zelle",
    counterpartyAccountId: null,
  });
  assert.equal(budget.view().readyToAssign, 110_000);
  assert.equal(
    budget.book.budgets.alan!.transactions.find((item) => item.id === "zelle")!
      .kind,
    "income",
  );
});

void test("Mom's repayment can move to Dad, who owed the same", () => {
  const budget = momPaysTheCard();
  let book = withPerson(budget.book, "alan", "Dad");
  book = execute(book, "alan", {
    type: "transaction.upsert",
    id: "golf",
    transactionId: "golf",
    accountId: "checking",
    date: `${month}-01`,
    amount: -30_000,
    payee: "Golf",
    counterpartyShare: { accountId: personId("Dad"), amount: 30_000 },
    recordedAt: `${month}-01T12:00:00Z`,
  });
  const repaid = (from: string, id: string) => {
    book = execute(book, "alan", {
      type: "transaction.repayment",
      id,
      transactionId: "payment",
      counterpartyAccountId: personId(from),
    });
    const view = projectBook(book, "alan", month);
    return ["Mom", "Dad"].map(
      (name) =>
        view.accounts.find((item) => item.id === personId(name))!.balance,
    );
  };
  assert.deepEqual(repaid("Mom", "to-mom"), [0, 30_000]);
  assert.deepEqual(repaid("Mom", "to-mom-again"), [0, 30_000]);
  assert.deepEqual(repaid("Dad", "to-dad"), [30_000, 0]);
});

void test("a payment is refused from someone who owed less, and for anything but posted money coming in", () => {
  const budget = momPaysTheCard();
  const repay = (transactionId: string, from: string | null) =>
    budget.run({
      type: "transaction.repayment",
      transactionId,
      counterpartyAccountId: from && personId(from),
    });

  budget.run({
    type: "transaction.upsert",
    transactionId: "early",
    accountId: "sapphire",
    date: `${month}-01`,
    amount: 30_001,
    payee: "Payment Thank You",
    recordedAt: `${month}-01T12:00:00Z`,
  });
  assert.throws(() => repay("early", "Mom"), /Mom owed less than this/);

  budget.run({
    type: "transaction.upsert",
    transactionId: "pending",
    accountId: "sapphire",
    date: `${month}-02`,
    amount: 100,
    payee: "Payment Thank You",
    status: "pending",
    recordedAt: `${month}-02T12:00:00Z`,
  });
  assert.throws(() => repay("pending", "Mom"), /once it posts/);
  assert.throws(() => repay("dinner", "Mom"), /Only money coming in/);
  assert.throws(() => repay("payment", null), /isn't a repayment/);
  assert.throws(() => repay("payment", "Nobody"), {
    name: AccountingError.name,
    message: "Account access denied",
  });

  budget.run({
    type: "transaction.upsert",
    transactionId: "deposit",
    accountId: "checking",
    date: `${month}-02`,
    amount: 100,
    payee: "Deposit",
    recordedAt: `${month}-02T12:00:00Z`,
  });
  budget.run({
    type: "transaction.upsert",
    transactionId: "nothing",
    accountId: "checking",
    date: `${month}-02`,
    amount: 0,
    payee: "Zero",
    recordedAt: `${month}-02T12:00:00Z`,
  });
  assert.throws(() => repay("nothing", "Mom"), /Only money coming in/);
  budget.run({ type: "transaction.remove", transactionId: "deposit" });
  assert.throws(() => repay("deposit", "Mom"), /access denied/);
});

void test("the partner pays through a settlement, not a repayment", () => {
  let book = withPeople(
    addMember(createBook("alan", "Alan", month), "kim", "Kim", month),
  );
  book = execute(book, "alan", {
    type: "account.add",
    id: "card",
    accountId: "sapphire",
    name: "Sapphire",
    kind: "credit",
    openingBalance: 0,
  });
  book = execute(book, "alan", {
    type: "transaction.upsert",
    id: "payment",
    transactionId: "payment",
    accountId: "sapphire",
    date: `${month}-02`,
    amount: 1_000,
    payee: "Payment Thank You",
    recordedAt: `${month}-02T12:00:00Z`,
  });
  const partner = book.budgets.alan!.accounts.find(
    (account) => account.linkedUserId === "kim",
  )!;

  assert.throws(
    () =>
      execute(book, "alan", {
        type: "transaction.repayment",
        id: "from-kim",
        transactionId: "payment",
        counterpartyAccountId: partner.id,
      }),
    /settlement/,
  );
});
