import assert from "node:assert/strict";
import test from "node:test";
import {
  addMember,
  createBook,
  execute,
  projectBook,
  type Book,
} from "../../src/domain/engine";
import { withPeople } from "../../src/domain/people";
import { linkedPersonId } from "./fixtures/people";

// Anna pays a $100 dinner on October 12 and shares half with Alan, so $50
// of it is her own spending.
function dinner(expenseMonth?: string): Book {
  let book: Book = withPeople(
    addMember(createBook("alan", "Alan", "2026-10"), "anna", "Anna", "2026-10"),
  );
  book = execute(book, "anna", {
    type: "account.add",
    id: "add-checking",
    accountId: "checking",
    name: "Checking",
    kind: "cash",
    openingBalance: 100_000,
  });
  book = execute(book, "anna", {
    type: "category.add",
    id: "add-food",
    categoryId: "food",
    name: "Food",
  });
  return execute(book, "anna", {
    type: "transaction.upsert",
    id: "pay-dinner",
    transactionId: "dinner",
    accountId: "checking",
    date: "2026-10-12",
    amount: -10_000,
    payee: "Noodle House",
    status: "posted",
    categoryId: "food",
    ...(expenseMonth ? { expenseMonth } : {}),
    counterpartyShare: {
      accountId: linkedPersonId(book, "anna"),
      amount: 5_000,
    },
    recordedAt: "2026-10-12T20:00:00Z",
  });
}

const redate = (book: Book, date: string) =>
  execute(book, "alan", {
    type: "partner.edit",
    id: "redate",
    entryId: "anna:dinner:dinner",
    date,
    recordedAt: "2026-10-13T12:00:00Z",
  });

// What Anna spent on herself in a month: her half of the dinner.
const spent = (book: Book, month: string) =>
  projectBook(book, "anna", month).personalSpending;

void test("moving a shared purchase to another month moves the payer's spending with it", () => {
  const moved = redate(dinner(), "2026-11-03");
  assert.equal(spent(moved, "2026-10"), 0);
  assert.equal(spent(moved, "2026-11"), 5_000);
});

void test("a shared purchase counted in a month chosen on purpose stays there when its date changes", () => {
  const moved = redate(dinner("2026-11"), "2026-10-20");
  assert.equal(spent(moved, "2026-10"), 0);
  assert.equal(spent(moved, "2026-11"), 5_000);
});
