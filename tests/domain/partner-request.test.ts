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

const month = "2026-10";

// Alan and Anna share a household; each has a checking account.
function household(): Book {
  let book = withPeople(
    addMember(createBook("alan", "Alan", month), "anna", "Anna", month),
  );
  for (const actor of ["alan", "anna"])
    book = execute(book, actor, {
      type: "account.add",
      id: `checking-${actor}`,
      accountId: "checking",
      name: "Checking",
      kind: "cash",
      openingBalance: 100_000,
    });
  return book;
}

// A payment between the partners, from `payer` to the other.
function pay(
  book: Book,
  id: string,
  payer: "alan" | "anna",
  date: string,
  amount: number,
): Book {
  const payee = payer === "alan" ? "anna" : "alan";
  return execute(book, payer, {
    type: "partner.settle",
    id,
    settlementId: id,
    method: "Venmo",
    legs: [
      {
        userId: payer,
        accountId: "checking",
        date,
        amount: -amount,
        payee: "Venmo out",
      },
      {
        userId: payee,
        accountId: "checking",
        date,
        amount,
        payee: "Venmo in",
      },
    ],
  });
}

const request = (book: Book) => projectBook(book, "alan", month).partnerRequest;

void test("nobody has asked until a partner does, and both partners then see the same request", () => {
  let book = household();
  assert.equal(request(book), null);
  book = execute(book, "alan", {
    type: "partner.request",
    id: "ask",
    requestId: "october",
    date: "2026-10-10",
    amount: 8_000,
  });
  const asked = {
    id: "october",
    requesterId: "alan",
    date: "2026-10-10",
    amount: 8_000,
    paid: 0,
    left: 8_000,
  };
  assert.deepEqual(request(book), asked);
  assert.deepEqual(projectBook(book, "anna", month).partnerRequest, asked);
});

void test("a request counts what the partner has paid since it was made, and never owes less than nothing", () => {
  let book = household();
  // Paid before the request, so not toward it.
  book = pay(book, "earlier", "anna", "2026-10-05", 1_000);
  book = execute(book, "alan", {
    type: "partner.request",
    id: "ask",
    requestId: "october",
    date: "2026-10-10",
    amount: 8_000,
  });
  // The requester paying the partner doesn't pay his own request down.
  book = pay(book, "other-way", "alan", "2026-10-11", 2_000);
  book = pay(book, "first", "anna", "2026-10-12", 5_000);
  assert.equal(request(book)!.paid, 5_000);
  assert.equal(request(book)!.left, 3_000);

  book = pay(book, "second", "anna", "2026-10-14", 5_000);
  assert.equal(request(book)!.paid, 10_000);
  assert.equal(request(book)!.left, 0);
});

void test("a newer request replaces the one before it", () => {
  let book = household();
  for (const [requestId, date, amount] of [
    ["first", "2026-10-10", 8_000],
    ["second", "2026-10-20", 2_500],
  ] as const)
    book = execute(book, "anna", {
      type: "partner.request",
      id: `ask-${requestId}`,
      requestId,
      date,
      amount,
    });
  assert.equal(request(book)!.id, "second");
  assert.equal(request(book)!.left, 2_500);
  assert.throws(
    () =>
      execute(book, "anna", {
        type: "partner.request",
        id: "ask-again",
        requestId: "second",
        date: "2026-10-21",
        amount: 100,
      }),
    /Request ID already exists/,
  );
});

void test("asking for money needs a partner to ask", () => {
  assert.throws(
    () =>
      execute(createBook("alan", "Alan", month), "alan", {
        type: "partner.request",
        id: "ask",
        requestId: "october",
        date: "2026-10-10",
        amount: 8_000,
      }),
    /Link budgets with your partner/,
  );
});
