import assert from "node:assert/strict";
import test from "node:test";
import { projectBook, type Book } from "../../src/domain/engine";
import { sharedDinner } from "./fixtures/paired-book";

const redate = (dinner: ReturnType<typeof sharedDinner>, date: string) =>
  dinner.run("alan", {
    type: "partner.edit",
    entryId: dinner.entryId,
    date,
    recordedAt: "2026-10-13T12:00:00Z",
  });

const spent = (book: Book, month: string) =>
  projectBook(book, "anna", month).personalSpending;

void test("moving a shared purchase to another month moves the payer's spending with it", () => {
  const moved = redate(sharedDinner(), "2026-11-03");
  assert.equal(spent(moved, "2026-10"), 0);
  assert.equal(spent(moved, "2026-11"), 5_000);
});

void test("a shared purchase counted in a month chosen on purpose stays there when its date changes", () => {
  const moved = redate(sharedDinner({ expenseMonth: "2026-11" }), "2026-12-03");
  assert.equal(
    moved.budgets.anna!.transactions.find(({ id }) => id === "dinner")!.date,
    "2026-12-03",
  );
  assert.equal(spent(moved, "2026-12"), 0);
  assert.equal(spent(moved, "2026-10"), 0);
  assert.equal(spent(moved, "2026-11"), 5_000);
});
