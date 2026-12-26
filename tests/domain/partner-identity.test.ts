import assert from "node:assert/strict";
import test from "node:test";
import {
  addMember,
  bookSchema,
  createBook,
  execute,
  projectBook,
  type Book,
} from "../../src/domain/engine";
import { rememberedCounterpartyShare } from "../../src/domain/payee-memory";
import { withPeople } from "../../src/domain/people";
import { asLegacyReimbursements, linkedPersonId } from "./fixtures/people";

const month = "2026-10";

function withChecking(book: Book, userId: string) {
  return execute(book, userId, {
    type: "account.add",
    id: `checking-${userId}`,
    accountId: "checking",
    name: "Checking",
    kind: "cash",
    openingBalance: 100_000,
  });
}

void test("partners can share purchases with the same transaction ID without overwriting each other's history", () => {
  let book = withPeople(
    addMember(createBook("alan", "Alan", month), "anna", "Anna", month),
  );
  for (const [payer, date, amount] of [
    ["alan", "2026-10-01", 1_000],
    ["anna", "2026-10-02", 2_000],
  ] as const) {
    book = execute(withChecking(book, payer), payer, {
      type: "transaction.upsert",
      id: `purchase-${payer}`,
      transactionId: "lunch",
      accountId: "checking",
      date,
      amount: -amount,
      payee: "Cafe",
      counterpartyShare: { accountId: linkedPersonId(book, payer), amount },
      recordedAt: `${date}T12:00:00Z`,
    });
  }

  const purchases = (viewer: string) =>
    projectBook(book, viewer, month).partnerLedger.map((row) => [
      row.entryId,
      row.change,
      row.history.map((change) => change.operationId),
    ]);
  assert.deepEqual(purchases("alan"), [
    ["anna:lunch:lunch", -2_000, ["purchase-anna"]],
    ["alan:lunch:lunch", 1_000, ["purchase-alan"]],
  ]);
  assert.deepEqual(purchases("anna"), [
    ["anna:lunch:lunch", 2_000, ["purchase-anna"]],
    ["alan:lunch:lunch", -1_000, ["purchase-alan"]],
  ]);
});

function legacyCafeShare() {
  const book = asLegacyReimbursements(
    withChecking(createBook("alan", "Alan", month), "alan"),
    "alan",
  );
  const budget = book.budgets.alan!;
  budget.categories.push({ id: "food", name: "Food", group: "Everyday" });
  budget.payeeMemory = {
    cafe: {
      payee: "Cafe",
      kind: "category",
      categoryId: "food",
      counterpartyShare: {
        accountId: "counterparty:reimbursements",
        counterpartyName: "Sam",
        amount: 500,
        of: 1_000,
      },
    },
  };
  return bookSchema.parse(book);
}

void test("converting reimbursements keeps a remembered half share after the original purchase is gone", () => {
  const budget = withPeople(legacyCafeShare()).budgets.alan!;
  assert.deepEqual(
    rememberedCounterpartyShare(budget, {
      payee: "Cafe",
      accountId: "checking",
      amount: -3_000,
    }),
    { accountId: "counterparty:person:sam", amount: 1_500 },
  );
});

void test("converting reimbursements refuses to reuse another category's ID for a person's envelope", () => {
  const book = legacyCafeShare();
  book.budgets.alan!.categories.push({
    id: "envelope:person:sam",
    name: "Savings",
    group: "Goals",
  });

  assert.throws(
    () => withPeople(book),
    /category already uses a paired envelope's ID/,
  );
});
