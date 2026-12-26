import assert from "node:assert/strict";
import test from "node:test";
import { bookToRows, rowsToBook } from "../../src/domain/rows";
import {
  rememberedCategory,
  rememberedCounterpartyShare,
} from "../../src/domain/payee-memory";
import {
  addMember,
  createBook,
  execute,
  projectBook,
  type Book,
  type Command,
} from "../../src/domain/engine";
import { withPeople } from "../../src/domain/people";
import type { CommandInput } from "./fixtures/command";
import { envelopeOf, personId, withPerson } from "./fixtures/people";

const month = "2026-10";

function solo() {
  let book = withPeople(createBook("alan", "Alan", month));
  for (const name of ["Mom", "Dad", "Friend"])
    book = withPerson(book, "alan", name);
  let sequence = 0;
  const run = (command: CommandInput) => {
    book = execute(book, "alan", {
      ...command,
      id: `operation-${++sequence}`,
    });
  };
  run({
    type: "account.add",
    accountId: "checking",
    name: "Checking",
    kind: "cash",
    openingBalance: 100_000,
  });
  return {
    run,
    get book() {
      return book;
    },
    view: (selectedMonth = month) => projectBook(book, "alan", selectedMonth),
  };
}

const people = (book: Book, userId: string) => {
  const view = projectBook(book, userId, month);
  return {
    accounts: view.accounts
      .filter((account) => account.kind === "person")
      .map(({ name, balance, linkedUserId }) => ({
        name,
        balance,
        ...(linkedUserId ? { linkedUserId } : {}),
      })),
    envelopes: view.categories
      .filter((category) => category.counterpartyAccountId)
      .map(({ name, group, counterpartyAccountId }) => ({
        name,
        group,
        person: view.accounts.find(
          (account) => account.id === counterpartyAccountId,
        )?.name,
      })),
  };
};

void test("a personal budget starts with nobody, and each person added gets an account and paired envelope in People", () => {
  const book = withPeople(createBook("alan", "Alan", month));
  assert.deepEqual(people(book, "alan"), { accounts: [], envelopes: [] });

  assert.deepEqual(people(withPerson(book, "alan", "Mom"), "alan"), {
    accounts: [{ name: "Mom", balance: 0 }],
    envelopes: [{ name: "Mom", group: "People", person: "Mom" }],
  });
});

void test("adding a person whose name is already one of your people is refused", () => {
  const book = withPerson(
    withPeople(createBook("alan", "Alan", month)),
    "alan",
    "Mom",
  );
  assert.throws(
    () =>
      execute(book, "alan", {
        type: "person.add",
        id: "again",
        accountId: personId("Mom 2"),
        name: " mom ",
      }),
    /already one of your people/,
  );
});

void test("renaming a person renames their account and paired envelope", () => {
  const book = execute(
    withPerson(withPeople(createBook("alan", "Alan", month)), "alan", "Mom"),
    "alan",
    {
      type: "person.rename",
      id: "rename",
      accountId: personId("Mom"),
      name: "Mother",
    },
  );
  assert.deepEqual(people(book, "alan"), {
    accounts: [{ name: "Mother", balance: 0 }],
    envelopes: [{ name: "Mother", group: "People", person: "Mother" }],
  });
});

void test("creating and renaming people use the same unique normalized name", () => {
  const book = withPerson(
    withPerson(createBook("alan", "Alan", month), "alan", "Mom Smith"),
    "alan",
    "Dad",
  );
  const before = structuredClone(book);
  for (const command of [
    {
      type: "person.rename",
      id: "rename-dad",
      accountId: personId("Dad"),
      name: " mom   SMITH ",
    },
    {
      type: "person.add",
      id: "add-duplicate",
      accountId: "another-mom",
      name: " mom   SMITH ",
    },
  ] satisfies Command[])
    assert.throws(
      () => execute(book, "alan", command),
      /already one of your people/,
    );
  assert.deepEqual(book, before);

  const renamed = execute(book, "alan", {
    type: "person.rename",
    id: "change-spelling",
    accountId: personId("Mom Smith"),
    name: "MOM SMITH",
  });
  assert.deepEqual(
    people(renamed, "alan").accounts.map((account) => account.name),
    ["MOM SMITH", "Dad"],
  );
});

void test("partners each get a person linked to the other, ahead of everyone else, and adding them again changes nothing", () => {
  let book = withPerson(
    withPeople(createBook("alan", "Alan", month)),
    "alan",
    "Mom",
  );
  book = withPeople(addMember(book, "anna", "Anna", month));

  assert.deepEqual(people(book, "alan"), {
    accounts: [
      { name: "Partner", balance: 0, linkedUserId: "anna" },
      { name: "Mom", balance: 0 },
    ],
    envelopes: [
      { name: "Mom", group: "People", person: "Mom" },
      { name: "Partner", group: "People", person: "Partner" },
    ],
  });
  assert.deepEqual(people(book, "anna"), {
    accounts: [{ name: "Partner", balance: 0, linkedUserId: "alan" }],
    envelopes: [{ name: "Partner", group: "People", person: "Partner" }],
  });
  assert.deepEqual(withPeople(book), book);
});

void test("a float assigned to a person's envelope comes out of Ready to Assign and stays available", () => {
  const budget = solo();
  assert.equal(budget.view().readyToAssign, 100_000);

  budget.run({
    type: "assign.set",
    categoryId: envelopeOf("Mom"),
    month,
    amount: 20_000,
  });

  const envelope = (view: ReturnType<typeof budget.view>) =>
    view.categories.find((item) => item.id === envelopeOf("Mom"))!;
  assert.equal(budget.view().readyToAssign, 80_000);
  assert.equal(envelope(budget.view()).available, 20_000);
  assert.equal(budget.view("2026-11").readyToAssign, 80_000);
  assert.equal(envelope(budget.view("2026-11")).available, 20_000);
});

void test("spending can't be categorized into a paired envelope", () => {
  const budget = solo();
  const purchase = {
    type: "transaction.upsert",
    transactionId: "lunch",
    accountId: "checking",
    date: "2026-10-05",
    amount: -1_500,
    payee: "Lunch",
  } as const;

  assert.throws(
    () => budget.run({ ...purchase, categoryId: envelopeOf("Mom") }),
    /paired envelope/,
  );
  budget.run(purchase);
  assert.throws(
    () =>
      budget.run({
        type: "transaction.categorize",
        transactionId: "lunch",
        categoryId: envelopeOf("Mom"),
      }),
    /paired envelope/,
  );
  assert.throws(
    () =>
      budget.run({
        type: "transaction.categorize.batch",
        transactionIds: ["lunch"],
        categoryId: envelopeOf("Mom"),
      }),
    /paired envelope/,
  );
});

void test("nothing is recorded on a counterparty account directly", () => {
  const budget = solo();
  const entry = /come from shares, repayments, and settlements/;

  assert.throws(
    () =>
      budget.run({
        type: "transaction.upsert",
        transactionId: "owed",
        accountId: personId("Mom"),
        date: "2026-10-05",
        amount: 4_000,
        payee: "Sam",
      }),
    entry,
  );
  assert.throws(
    () =>
      budget.run({
        type: "transaction.upsert",
        transactionId: "repaid",
        accountId: "checking",
        transferAccountId: personId("Mom"),
        date: "2026-10-05",
        amount: 4_000,
        payee: "Transfer",
      }),
    entry,
  );
  assert.throws(
    () =>
      budget.run({
        type: "account.reconcile",
        accountId: personId("Mom"),
        date: "2026-10-05",
        balance: 4_000,
        adjustmentId: "adjust",
      }),
    entry,
  );
  assert.equal(budget.view().readyToAssign, 100_000);
});

void test("a purchase entirely for Mom needs no personal category and can be reviewed", () => {
  const budget = solo();
  budget.run({
    type: "transaction.upsert",
    transactionId: "noodles",
    accountId: "checking",
    date: "2026-10-05",
    amount: -1_154,
    payee: "Noodles Plus",
    counterpartyShare: {
      accountId: personId("Mom"),
      amount: 1_154,
    },
    recordedAt: "2026-10-05T12:00:00Z",
    reviewed: false,
  });
  budget.run({ type: "transaction.approve", transactionIds: ["noodles"] });
  const view = budget.view();
  assert.equal(view.personalSpending, 0);
  assert.equal(view.readyToAssign, 100_000);
  assert.equal(
    view.accounts.find((item) => item.id === "checking")!.balance,
    98_846,
  );
  assert.equal(
    view.accounts.find((item) => item.id === personId("Mom"))!.balance,
    1_154,
  );
  assert.equal(
    view.categories.find(
      (item) => item.counterpartyAccountId === personId("Mom"),
    )!.available,
    -1_154,
  );
  assert.equal(
    view.budget.transactions.find(({ id }) => id === "noodles")!.categoryId,
    undefined,
  );
  assert.equal(
    view.budget.transactions.find(({ id }) => id === "noodles")!.reviewed,
    true,
  );
});

void test("repayment funds a fully shared card purchase and a later refund leaves money owed back to Mom", () => {
  const budget = solo();
  budget.run({
    type: "account.add",
    accountId: "card",
    name: "Card",
    kind: "credit",
    openingBalance: 0,
  });
  budget.run({
    type: "transaction.upsert",
    transactionId: "noodles",
    accountId: "card",
    date: "2026-10-05",
    amount: -1_154,
    payee: "Noodles Plus",
    counterpartyShare: {
      accountId: personId("Mom"),
      amount: 1_154,
    },
    recordedAt: "2026-10-05T12:00:00Z",
  });
  assert.equal(
    budget.view().accounts.find((item) => item.id === "card")!.reserve,
    0,
  );
  budget.run({
    type: "counterparty.receive",
    counterpartyAccountId: personId("Mom"),
    cashAccountId: "checking",
    date: "2026-10-06",
    amount: 1_154,
    recordedAt: "2026-10-06T12:00:00Z",
  });
  assert.equal(
    budget.view().accounts.find((item) => item.id === "card")!.reserve,
    1_154,
  );
  budget.run({
    type: "transaction.upsert",
    transactionId: "refund",
    accountId: "card",
    date: "2026-10-07",
    amount: 1_154,
    payee: "Noodles Plus",
    counterpartyShare: {
      accountId: personId("Mom"),
      amount: 1_154,
    },
    recordedAt: "2026-10-07T12:00:00Z",
  });
  const view = budget.view();
  assert.equal(
    view.budget.transactions.find((item) => item.id === "refund")!.categoryId,
    undefined,
  );
  assert.equal(view.accounts.find((item) => item.id === "card")!.balance, 0);
  assert.equal(
    view.accounts.find((item) => item.id === personId("Mom"))!.balance,
    -1_154,
  );
  assert.equal(
    view.categories.find(
      (item) => item.counterpartyAccountId === personId("Mom"),
    )!.available,
    1_154,
  );
  assert.equal(view.readyToAssign, 100_000);
  assert.equal(view.personalSpending, 0);
});

void test("taking back part or all of Mom's share asks for a personal category at that point", () => {
  const budget = solo();
  budget.run({ type: "category.add", categoryId: "dining", name: "Dining" });
  const purchase = {
    type: "transaction.upsert",
    transactionId: "noodles",
    accountId: "checking",
    date: "2026-10-05",
    amount: -1_154,
    payee: "Noodles Plus",
    recordedAt: "2026-10-05T12:00:00Z",
  } as const;
  const share = {
    accountId: personId("Mom"),
    amount: 1_154,
  };
  budget.run({ ...purchase, counterpartyShare: share });
  assert.throws(
    () => budget.run({ ...purchase, counterpartyShare: null }),
    /category/,
  );
  assert.throws(
    () =>
      budget.run({ ...purchase, counterpartyShare: { ...share, amount: 700 } }),
    /category/,
  );
  budget.run({
    ...purchase,
    categoryId: "dining",
    counterpartyShare: { ...share, amount: 700 },
  });
  assert.equal(budget.view().personalSpending, 454);
  assert.equal(
    budget.view().categories.find((item) => item.id === "dining")!.activity,
    -454,
  );
  budget.run({ ...purchase, categoryId: "dining", counterpartyShare: share });
  assert.equal(
    budget.view().budget.transactions.find(({ id }) => id === "noodles")!
      .categoryId,
    undefined,
  );
  budget.run({ ...purchase, categoryId: "dining", counterpartyShare: null });
  assert.equal(budget.view().personalSpending, 1_154);
  assert.equal(
    budget.view().accounts.find((item) => item.id === personId("Mom"))!.balance,
    0,
  );
});

void test("a split keeps its fully reimbursable line without a category through save and load", () => {
  const budget = solo();
  budget.run({ type: "category.add", categoryId: "dining", name: "Dining" });
  budget.run({
    type: "transaction.upsert",
    transactionId: "dinner",
    accountId: "checking",
    date: "2026-10-05",
    amount: -2_000,
    payee: "Noodles Plus",
    recordedAt: "2026-10-05T12:00:00Z",
    lines: [
      { lineId: "mine", categoryId: "dining", amount: -846 },
      {
        lineId: "mom",
        amount: -1_154,
        counterpartyShare: {
          accountId: personId("Mom"),
          amount: 1_154,
        },
      },
    ],
  });
  const restored = rowsToBook(bookToRows(budget.book));
  const view = projectBook(restored, "alan", month);
  assert.equal(view.personalSpending, 846);
  assert.equal(
    view.categories.find((item) => item.id === "dining")!.activity,
    -846,
  );
  assert.equal(
    view.accounts.find((item) => item.id === personId("Mom"))!.balance,
    1_154,
  );
  assert.equal(
    view.budget.transactions.find(({ id }) => id === "dinner")!.lines![1]!
      .categoryId,
    undefined,
  );
});

void test("a fully reimbursable payee remembers the person without a purpose category", () => {
  const budget = solo();
  budget.run({
    type: "transaction.upsert",
    transactionId: "noodles",
    accountId: "checking",
    date: "2026-10-05",
    amount: -1_154,
    payee: "Noodles Plus",
    recordedAt: "2026-10-05T12:00:00Z",
    counterpartyShare: {
      accountId: personId("Mom"),
      amount: 1_154,
    },
  });
  const restored = rowsToBook(bookToRows(budget.book)).budgets.alan!;
  const next = { payee: "NOODLES PLUS", accountId: "checking", amount: -2_000 };
  assert.equal(rememberedCategory(restored, next), undefined);
  assert.deepEqual(rememberedCounterpartyShare(restored, next), {
    accountId: personId("Mom"),
    amount: 2_000,
  });
  assert.equal(
    rememberedCounterpartyShare(restored, { ...next, amount: 2_000 }),
    undefined,
  );
});

function sharedOrder(amount: number, share: number) {
  const budget = solo();
  budget.run({ type: "category.add", categoryId: "home", name: "Home" });
  budget.run({
    type: "transaction.upsert",
    transactionId: "order",
    accountId: "checking",
    date: "2026-10-05",
    amount,
    payee: "Amazon",
    categoryId: "home",
    recordedAt: "2026-10-05T12:00:00Z",
    counterpartyShare: { accountId: personId("Mom"), amount: share },
  });
  return budget;
}
const nextOrder = (book: Book, amount?: number) =>
  rememberedCounterpartyShare(rowsToBook(bookToRows(book)).budgets.alan!, {
    payee: "AMAZON",
    accountId: "checking",
    amount,
  });

void test("a payee shared half is remembered as half of whatever it costs next", () => {
  const { book } = sharedOrder(-10_000, 5_000);
  assert.deepEqual(nextOrder(book, -15_001), {
    accountId: personId("Mom"),
    amount: 7_500,
  });
  assert.deepEqual(nextOrder(book, -3_001), {
    accountId: personId("Mom"),
    amount: 1_500,
  });
});

void test("an amount entered as a payee's share is reused only when the payee costs the same again", () => {
  const { book } = sharedOrder(-10_000, 3_000);
  assert.deepEqual(nextOrder(book, -10_000), {
    accountId: personId("Mom"),
    amount: 3_000,
  });
  assert.equal(nextOrder(book, -15_001), undefined);
  assert.equal(nextOrder(book, -2_000), undefined);
});

void test("a remembered share waits for an amount to be sized on", () => {
  assert.equal(nextOrder(sharedOrder(-10_000, 5_000).book), undefined);
  assert.equal(nextOrder(sharedOrder(-10_000, 3_000).book), undefined);
  assert.equal(nextOrder(sharedOrder(-10_000, 10_000).book), undefined);
});

// The book as it was stored before a remembered share kept the amount it
// was sized on.
const storedBefore = (book: Book) =>
  rowsToBook(
    bookToRows(book).map((row) =>
      row.table === "payeeMemory" && row.data?.counterpartyShare
        ? {
            ...row,
            data: {
              ...row.data,
              counterpartyShare: {
                accountId: row.data.counterpartyShare.accountId,
                amount: row.data.counterpartyShare.amount,
              },
            },
          }
        : row,
    ),
  );
const copiedOrder = (budget: ReturnType<typeof solo>, share: number) =>
  budget.run({
    type: "transaction.upsert",
    transactionId: "copied",
    accountId: "checking",
    date: "2026-10-20",
    amount: -15_001,
    payee: "Amazon",
    categoryId: "home",
    recordedAt: "2026-10-20T12:00:00Z",
    counterpartyShare: { accountId: personId("Mom"), amount: share },
  });

void test("a share remembered before memory kept its purchase amount is half when a purchase still carries it as half", () => {
  const budget = sharedOrder(-10_000, 5_000);
  copiedOrder(budget, 5_000);
  assert.deepEqual(nextOrder(storedBefore(budget.book), -18_000), {
    accountId: personId("Mom"),
    amount: 9_000,
  });
});

void test("an entered amount remembered before memory kept its purchase amount is reused only when one purchase amount carries it", () => {
  const budget = sharedOrder(-10_000, 3_000);
  const one = storedBefore(budget.book);
  assert.deepEqual(nextOrder(one, -10_000), {
    accountId: personId("Mom"),
    amount: 3_000,
  });
  assert.equal(nextOrder(one, -15_001), undefined);
  copiedOrder(budget, 3_000);
  const two = storedBefore(budget.book);
  assert.equal(nextOrder(two, -10_000), undefined);
  assert.equal(nextOrder(two, -15_001), undefined);
});

void test("a share written off to nothing is not remembered for the payee's next purchase", () => {
  const budget = sharedOrder(-10_000, 5_000);
  budget.run({
    type: "transaction.upsert",
    transactionId: "order",
    revision: 2,
    accountId: "checking",
    date: "2026-10-05",
    amount: -10_000,
    payee: "Amazon",
    categoryId: "home",
    recordedAt: "2026-10-06T12:00:00Z",
    counterpartyShare: { accountId: personId("Mom"), amount: 0 },
  });
  assert.equal(nextOrder(budget.book, -10_000), undefined);
  assert.equal(nextOrder(budget.book, -15_001), undefined);
});

void test("changing only the amount of an earlier shared purchase keeps the payee's newer memory", () => {
  const budget = sharedOrder(-10_000, 3_000);
  budget.run({ type: "category.add", categoryId: "gifts", name: "Gifts" });
  budget.run({
    type: "transaction.upsert",
    transactionId: "mine",
    accountId: "checking",
    date: "2026-10-08",
    amount: -2_500,
    payee: "Amazon",
    categoryId: "gifts",
    recordedAt: "2026-10-08T12:00:00Z",
  });
  budget.run({
    type: "transaction.upsert",
    transactionId: "order",
    revision: 2,
    accountId: "checking",
    date: "2026-10-05",
    amount: -11_000,
    payee: "Amazon",
    categoryId: "home",
    recordedAt: "2026-10-09T12:00:00Z",
  });
  const restored = rowsToBook(bookToRows(budget.book)).budgets.alan!;
  for (const amount of [-10_000, -11_000]) {
    const next = { payee: "AMAZON", accountId: "checking", amount };
    assert.equal(rememberedCategory(restored, next), "gifts");
    assert.equal(rememberedCounterpartyShare(restored, next), undefined);
  }
});

// A pending $40.00 dinner shared with Mom, then posted by the bank for a
// different amount: Mom's share afterwards.
function shareAfterPosting(share: number, posted: number) {
  const budget = solo();
  budget.run({ type: "category.add", categoryId: "dining", name: "Dining" });
  const dinner = {
    type: "transaction.upsert",
    transactionId: "dinner",
    accountId: "checking",
    date: "2026-10-05",
    payee: "Noodles Plus",
    categoryId: "dining",
    recordedAt: "2026-10-05T12:00:00Z",
  } as const;
  budget.run({
    ...dinner,
    amount: -4_000,
    status: "pending",
    counterpartyShare: { accountId: personId("Mom"), amount: share },
  });
  const updated = execute(
    budget.book,
    "alan",
    { ...dinner, id: "posted", amount: posted, status: "posted" },
    "provider",
  );
  return projectBook(updated, "alan", month).budget.transactions.find(
    ({ id }) => id === "dinner",
  )!.counterpartyShare?.amount;
}

void test("a bank amount update keeps a half share at half and an entered share as entered", () => {
  assert.equal(shareAfterPosting(2_000, -4_801), 2_400);
  assert.equal(shareAfterPosting(1_000, -4_801), 1_000);
  assert.equal(shareAfterPosting(3_000, -2_500), 2_500);
});

void test("a bank amount update keeps a category-free purchase fully reimbursable", () => {
  const budget = solo();
  const purchase = {
    type: "transaction.upsert",
    transactionId: "noodles",
    accountId: "checking",
    date: "2026-10-05",
    amount: -1_154,
    payee: "Noodles Plus",
    status: "pending",
    recordedAt: "2026-10-05T12:00:00Z",
  } as const;
  budget.run({
    ...purchase,
    counterpartyShare: {
      accountId: personId("Mom"),
      amount: 1_154,
    },
  });
  const updated = execute(
    budget.book,
    "alan",
    { ...purchase, id: "posted", amount: -1_500, status: "posted" },
    "provider",
  );
  const view = projectBook(updated, "alan", month);
  assert.equal(view.personalSpending, 0);
  assert.equal(
    view.accounts.find((item) => item.id === personId("Mom"))!.balance,
    1_500,
  );
  assert.equal(
    view.budget.transactions.find(({ id }) => id === "noodles")!.categoryId,
    undefined,
  );
});

void test("a bank amount update keeps each split line's half share at half and its entered share as entered", () => {
  const budget = solo();
  budget.run({ type: "category.add", categoryId: "dining", name: "Dining" });
  const purchase = {
    type: "transaction.upsert",
    transactionId: "noodles",
    accountId: "checking",
    date: "2026-10-05",
    payee: "Noodles Plus",
    recordedAt: "2026-10-05T12:00:00Z",
  } as const;
  budget.run({
    ...purchase,
    amount: -2_004,
    lines: [
      { name: "Mom", amount: 501 },
      { name: "Dad", amount: 300 },
    ].map(({ name, amount }) => ({
      lineId: `with-${name}`,
      categoryId: "dining",
      amount: -1_002,
      counterpartyShare: { accountId: personId(name), amount },
    })),
  });
  const updated = execute(
    budget.book,
    "alan",
    { ...purchase, id: "posted", amount: -3_006 },
    "provider",
  );
  assert.deepEqual(
    projectBook(updated, "alan", month)
      .budget.transactions.find(({ id }) => id === "noodles")!
      .lines!.map(({ amount, counterpartyShare }) => [
        amount,
        counterpartyShare,
      ]),
    [
      [-1_503, { accountId: personId("Mom"), amount: 751 }],
      [-1_503, { accountId: personId("Dad"), amount: 300 }],
    ],
  );
});

void test("rounding a bank amount update keeps fully reimbursable split lines whole", () => {
  const budget = solo();
  const purchase = {
    type: "transaction.upsert",
    transactionId: "noodles",
    accountId: "checking",
    date: "2026-10-05",
    amount: -1_000,
    payee: "Noodles Plus",
    recordedAt: "2026-10-05T12:00:00Z",
  } as const;
  budget.run({
    ...purchase,
    lines: [300, 300, 400].map((amount, index) => ({
      lineId: `person-${index}`,
      amount: -amount,
      counterpartyShare: {
        accountId: personId(["Mom", "Dad", "Friend"][index]!),
        amount,
      },
    })),
  });
  const updated = execute(
    budget.book,
    "alan",
    {
      ...purchase,
      id: "posted",
      amount: -1_101,
    },
    "provider",
  );
  const view = projectBook(updated, "alan", month);
  assert.equal(view.personalSpending, 0);
  const lines = view.budget.transactions.find(
    ({ id }) => id === "noodles",
  )!.lines!;
  assert.deepEqual(
    lines.map(({ amount, counterpartyShare }) => [amount, counterpartyShare]),
    [
      [-330, { accountId: personId("Mom"), amount: 330 }],
      [-330, { accountId: personId("Dad"), amount: 330 }],
      [-441, { accountId: personId("Friend"), amount: 441 }],
    ],
  );
  assert.equal(
    view.accounts
      .filter((item) => item.kind === "person")
      .reduce((total, item) => total + item.balance, 0),
    1_101,
  );
});

void test("batch categorization leaves fully reimbursable lines without a purpose", () => {
  const budget = solo();
  budget.run({
    type: "category.add",
    categoryId: "dining",
    name: "Dining",
    group: "Everyday",
  });
  budget.run({
    type: "transaction.upsert",
    transactionId: "noodles",
    accountId: "checking",
    date: "2026-10-05",
    amount: -1_154,
    payee: "Noodles Plus",
    recordedAt: "2026-10-05T12:00:00Z",
    counterpartyShare: {
      accountId: personId("Mom"),
      amount: 1_154,
    },
  });
  assert.equal(budget.view().personalSpending, 0);
  budget.run({ type: "category.add", categoryId: "food", name: "Food" });
  budget.run({
    type: "transaction.upsert",
    transactionId: "dinner",
    accountId: "checking",
    date: "2026-10-06",
    amount: -2_000,
    payee: "Dinner",
    recordedAt: "2026-10-06T12:00:00Z",
    lines: [
      { lineId: "mine", categoryId: "food", amount: -846 },
      {
        lineId: "mom",
        amount: -1_154,
        counterpartyShare: { accountId: personId("Mom"), amount: 1_154 },
      },
    ],
  });
  budget.run({
    type: "transaction.categorize.batch",
    transactionIds: ["noodles", "dinner"],
    categoryId: "dining",
  });
  const view = budget.view();
  const noodles = view.budget.transactions.find(({ id }) => id === "noodles")!;
  const dinner = view.budget.transactions.find(({ id }) => id === "dinner")!;
  assert.equal(noodles.categoryId, undefined);
  assert.equal(noodles.history.at(-1)?.reason, "categorized");
  assert.equal(dinner.history.at(-1)?.reason, "categorized");
  assert.deepEqual(
    dinner.lines?.map(({ id, categoryId }) => [id, categoryId]),
    [
      ["mine", "dining"],
      ["mom", undefined],
    ],
  );
  assert.equal(view.personalSpending, 846);
});
