import assert from "node:assert/strict";
import test from "node:test";
import { createBook, execute } from "../../src/domain/engine";

void test("adding a person cannot reuse an existing category as their envelope", () => {
  const book = execute(createBook("alex", "Alex", "2026-10"), "alex", {
    type: "category.add",
    id: "category",
    categoryId: "envelope:friend",
    name: "Dinner",
  });
  assert.throws(
    () =>
      execute(book, "alex", {
        type: "person.add",
        id: "person",
        accountId: "counterparty:friend",
        name: "Friend",
      }),
    /Category ID already exists/,
  );
});

void test("only adding a credit card reserves its payment category ID", () => {
  const book = execute(createBook("alex", "Alex", "2026-10"), "alex", {
    type: "category.add",
    id: "category",
    categoryId: "card:checking",
    name: "Dinner",
  });
  const add = (kind: "cash" | "credit") =>
    execute(book, "alex", {
      type: "account.add",
      id: "opening",
      accountId: "checking",
      name: "Checking",
      kind,
      openingBalance: 0,
    });
  assert.equal(add("cash").budgets.alex!.accounts.length, 1);
  assert.throws(() => add("credit"), /Category ID already exists/);
});
