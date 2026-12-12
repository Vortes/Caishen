import assert from "node:assert/strict";
import test from "node:test";
import {
  addMember,
  createBook,
  execute,
  type Budget,
} from "../../src/domain/engine";
import {
  classifyRegisterEntry,
  directEntryAccounts,
  pendingPaymentMatches,
  type EditCapability,
} from "../../src/domain/register-entry";
import { buildCommandCorpus } from "./fixtures/command-corpus";
import { withPeople } from "../../src/domain/people";
import { personId, withPerson } from "./fixtures/people";

const activeAccount = (budget: Budget, accountId: string) =>
  !budget.accounts.find((account) => account.id === accountId)?.inactive;

void test("register entries name every transaction shape and its register edit capability", () => {
  const { steps, book } = buildCommandCorpus();
  const refunded = execute(book, "alex", {
    type: "transaction.upsert",
    id: "refund-shape",
    transactionId: "refund-shape",
    accountId: "checking",
    date: "2026-01-10",
    amount: 100,
    payee: "Refund",
    categoryId: "food",
  });
  const budgets = [
    ...steps.flatMap(({ after }) => Object.values(after.budgets)),
    ...Object.values(refunded.budgets),
  ];
  const editable = { ok: true, command: "transaction.upsert" } as const;
  const engineWritten = {
    ok: false,
    reason: "This kind of transaction cannot be edited in the register",
  } as const;
  // A card credit entered from the bank inbox while pending stays editable
  // until it posts.
  const expected: Record<string, EditCapability> = {
    adjustment: editable,
    "card-payment": editable,
    income: editable,
    "loan-payment": editable,
    purchase: editable,
    refund: editable,
    reimbursement: engineWritten,
    "statement-credit pending": editable,
    "statement-credit posted": engineWritten,
    transfer: editable,
  };
  const seen = new Set<string>();
  for (const budget of budgets) {
    // An inactive account's records are read-only (account-status.test.ts).
    for (const transaction of budget.transactions.filter(
      (item) => !item.removed && activeAccount(budget, item.accountId),
    )) {
      const entry = classifyRegisterEntry(budget, transaction);
      assert.equal(entry.origin, "transaction");
      if (entry.origin !== "transaction") continue;
      assert.equal(entry.shape.kind, transaction.kind);
      const key =
        entry.shape.kind === "statement-credit"
          ? `${entry.shape.kind} ${transaction.status}`
          : entry.shape.kind;
      seen.add(key);
      assert.deepEqual(entry.capabilities.edit, expected[key], key);
    }
  }
  assert.deepEqual([...seen].sort(), [
    "adjustment",
    "card-payment",
    "income",
    "loan-payment",
    "purchase",
    "refund",
    "reimbursement",
    "statement-credit pending",
    "statement-credit posted",
    "transfer",
  ]);
});

void test("F3: direct entry accounts include cash, credit and tracking but exclude both counterparties", () => {
  let book = withPeople(
    addMember(createBook("a", "A", "2026-10"), "b", "B", "2026-10"),
  );
  for (const kind of ["cash", "credit", "tracking"] as const)
    book = execute(book, "a", {
      type: "account.add",
      id: kind,
      accountId: kind,
      name: kind,
      kind,
      openingBalance: 0,
    });
  const budget = book.budgets.a!;
  assert.deepEqual(
    directEntryAccounts(budget.accounts).map((account) => account.kind),
    ["cash", "credit", "tracking"],
  );
});

void test("F3: an existing counterparty entry cannot be edited as a direct transaction", () => {
  const book = withPerson(
    withPeople(createBook("a", "A", "2026-10")),
    "a",
    "Sam",
  );
  const budget = book.budgets.a!;
  const entry = classifyRegisterEntry(budget, {
    id: "direct",
    accountId: personId("Sam"),
    date: "2026-10-10",
    amount: -100,
    payee: "Sam",
    status: "posted",
    expenseMonth: "2026-10",
    kind: "purchase",
    revision: 1,
    reviewed: false,
    history: [],
  });
  assert.deepEqual(entry.capabilities.edit, {
    ok: false,
    reason:
      "Entries on a person's account come from shares, repayments, and settlements, not from the register",
  });
});

void test("register classification supplies category and split field rules for prospective entries", () => {
  let book = createBook("a", "A", "2026-10");
  for (const kind of ["cash", "tracking"] as const)
    book = execute(book, "a", {
      type: "account.add",
      id: kind,
      accountId: kind,
      name: kind,
      kind,
      openingBalance: 0,
    });
  const budget = book.budgets.a!;
  const input = {
    id: "draft",
    accountId: "cash",
    date: "2026-10-10",
    amount: -100,
    payee: "Draft",
    status: "posted" as const,
  };
  const entry = classifyRegisterEntry(budget, input);
  assert.equal(entry.origin, "transaction");
  if (entry.origin !== "transaction") return;
  assert.equal(entry.fields.category, "purpose");
  assert.equal(entry.fields.split, true);
  const transfer = classifyRegisterEntry(budget, {
    ...input,
    transferAccountId: "tracking",
  });
  assert.equal(transfer.origin, "transaction");
  if (transfer.origin !== "transaction") return;
  assert.equal(transfer.fields.category, "boundary");
  assert.equal(transfer.fields.split, false);
});

void test("balance adjustments are register-editable with a fixed category on cash, credit and tracking accounts", () => {
  for (const kind of ["cash", "credit", "tracking"] as const) {
    let book = execute(createBook("a", "A", "2026-10"), "a", {
      type: "account.add",
      id: "account",
      accountId: kind,
      name: kind,
      kind,
      openingBalance: 0,
      date: "2026-10-01",
    });
    book = execute(book, "a", {
      type: "account.reconcile",
      id: "reconcile",
      accountId: kind,
      date: "2026-10-10",
      balance: kind === "cash" ? 1000 : -1000,
      adjustmentId: "adjustment",
    });
    const budget = book.budgets.a!;
    const adjustment = budget.transactions.find(
      (item) => item.id === "adjustment",
    )!;
    const entry = classifyRegisterEntry(budget, adjustment);
    assert.deepEqual(entry.capabilities.edit, {
      ok: true,
      command: "transaction.upsert",
    });
    assert.equal(entry.capabilities.categorize.ok, false);
    assert.equal(entry.fields.category, kind === "cash" ? "purpose" : "none");
    assert.equal(entry.fields.needsCategory, false);
    assert.equal(entry.fields.split, false);
    assert.deepEqual(entry.capabilities.share, { mode: "none" });
  }
});

void test("removal is available only for active purchases, refunds, income and balance adjustments", () => {
  const { steps } = buildCommandCorpus();
  const removable = new Set(["purchase", "refund", "income", "adjustment"]);
  for (const { after } of steps) {
    for (const budget of Object.values(after.budgets)) {
      for (const transaction of budget.transactions.filter((item) =>
        activeAccount(budget, item.accountId),
      )) {
        const entry = classifyRegisterEntry(budget, transaction);
        assert.equal(
          entry.capabilities.remove?.ok,
          !transaction.removed && removable.has(transaction.kind),
          `${transaction.kind}: ${transaction.payee}`,
        );
        const confirmed = classifyRegisterEntry(budget, {
          ...transaction,
          reviewed: true,
          reconciled: true,
        });
        assert.equal(
          confirmed.capabilities.remove?.ok,
          !transaction.removed && removable.has(transaction.kind),
        );
        const removed = classifyRegisterEntry(budget, {
          ...transaction,
          removed: true,
        });
        assert.equal(removed.capabilities.remove?.ok, false);
      }
    }
  }
  const budget = steps.at(-1)!.after.budgets.alex!;
  const imported = classifyRegisterEntry(budget, {
    eligibility: "eligible",
    accountId: "checking",
    removed: false,
    quarantined: false,
    date: "2026-01-10",
    amount: -100,
    pending: false,
  });
  assert.equal(imported.capabilities.remove?.ok, false);
});

// Card payments the card's bank has posted: its import recorded both sides,
// and each checking side has no bank transaction yet.
function recordedCardPayments(dates: string[]) {
  let book = createBook("alex", "Payments", "2026-12");
  for (const [accountId, kind] of [
    ["checking", "cash"],
    ["card", "credit"],
  ] as const)
    book = execute(book, "alex", {
      type: "account.add",
      id: `add-${accountId}`,
      accountId,
      name: accountId,
      kind,
      openingBalance: kind === "cash" ? 500_000 : -200_000,
      date: "2026-12-01",
    });
  for (const date of dates)
    book = execute(
      book,
      "alex",
      {
        type: "transaction.upsert",
        id: `card-payment-${date}`,
        transactionId: `card-side-${date}`,
        accountId: "card",
        transferAccountId: "checking",
        date,
        amount: 76_622,
        payee: "AUTOPAY PAYMENT - THANK YOU",
        status: "posted",
        cleared: true,
        providerId: `card-bank-payment-${date}`,
      },
      "provider",
    );
  const budget = book.budgets.alex!;
  const checkingSides = budget.transactions.filter(
    (transaction) =>
      transaction.accountId === "checking" &&
      transaction.kind === "card-payment",
  );
  return { budget, checkingSides };
}

const pendingDebit = {
  eligibility: "eligible",
  accountId: "checking",
  date: "2026-12-07",
  amount: -76_622,
  pending: true,
  removed: false,
  quarantined: false,
} as const;

void test("a pending bank debit is matched with the card payment already recorded, and only unmatching records it again", () => {
  const { budget, checkingSides } = recordedCardPayments(["2026-12-07"]);
  const matches = pendingPaymentMatches(budget, [pendingDebit]);
  assert.deepEqual([...matches], [[pendingDebit, checkingSides[0]!.id]]);
  const entry = classifyRegisterEntry(budget, {
    ...pendingDebit,
    matchedTransactionId: matches.get(pendingDebit),
  });
  assert.equal(entry.payment?.id, checkingSides[0]!.id);
  assert.equal(entry.capabilities.categorize.ok, false);
  for (const action of ["record", "enter", "link"] as const)
    assert.deepEqual(
      entry.capabilities[action],
      {
        ok: false,
        reason:
          "This pending bank activity is a card payment already in your register. It links when your bank posts it.",
      },
      action,
    );
  assert.deepEqual(entry.capabilities.share, { mode: "none" });
  assert.deepEqual(entry.capabilities.unmatch, { ok: true });
});

void test("an unmatched pending bank debit is new activity like any other", () => {
  const { budget } = recordedCardPayments(["2026-12-07"]);
  const entry = classifyRegisterEntry(budget, pendingDebit);
  assert.equal(entry.payment, null);
  assert.deepEqual(entry.capabilities.enter, { ok: true });
  assert.equal(entry.capabilities.unmatch.ok, false);
});

void test("the posted bank debit of a recorded card payment is not matched while pending imports are", () => {
  const { budget } = recordedCardPayments(["2026-12-07"]);
  const posted = { ...pendingDebit, pending: false };
  assert.equal(pendingPaymentMatches(budget, [posted]).size, 0);
  const entry = classifyRegisterEntry(budget, posted);
  assert.deepEqual(entry.capabilities.link, { ok: true });
  assert.deepEqual(entry.capabilities.record, { ok: true });
});

void test("a pending bank debit that two recorded card payments could be waiting for is matched with neither", () => {
  const { budget } = recordedCardPayments(["2026-12-07", "2026-12-08"]);
  assert.equal(pendingPaymentMatches(budget, [pendingDebit]).size, 0);
});

void test("two bank debits waiting for one recorded card payment are matched with nothing", () => {
  const { budget } = recordedCardPayments(["2026-12-07"]);
  const second = { ...pendingDebit, date: "2026-12-08" };
  assert.equal(pendingPaymentMatches(budget, [pendingDebit, second]).size, 0);
  assert.equal(
    pendingPaymentMatches(budget, [pendingDebit, { ...second, pending: false }])
      .size,
    0,
  );
});

void test("a match with a card payment that no longer waits for its bank is no match", () => {
  const { budget, checkingSides } = recordedCardPayments(["2026-12-07"]);
  const linked = {
    ...budget,
    transactions: budget.transactions.map((transaction) =>
      transaction.id === checkingSides[0]!.id
        ? { ...transaction, providerId: "posted-bank-debit" }
        : transaction,
    ),
  };
  const entry = classifyRegisterEntry(linked, {
    ...pendingDebit,
    matchedTransactionId: checkingSides[0]!.id,
  });
  assert.equal(entry.payment, null);
  assert.deepEqual(entry.capabilities.enter, { ok: true });
});
