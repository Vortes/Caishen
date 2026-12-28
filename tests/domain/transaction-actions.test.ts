import assert from "node:assert/strict";
import test from "node:test";
import {
  createBook,
  execute,
  projectBook,
  type Command,
} from "../../src/domain/engine";

type Scenario = {
  source: "manual" | "bank";
  status: "pending" | "posted";
};

const scenarios: Scenario[] = [
  { source: "manual", status: "pending" },
  { source: "manual", status: "posted" },
  { source: "bank", status: "pending" },
  { source: "bank", status: "posted" },
];

function purchaseAndRefund({ source, status }: Scenario) {
  let book = createBook("owner", "Row actions", "2026-10");
  const setup: Command[] = [
    {
      type: "account.add",
      id: "account",
      accountId: "checking",
      name: "Checking",
      kind: "cash",
      openingBalance: 100_000,
    },
    { type: "category.add", id: "gifts", categoryId: "gifts", name: "Gifts" },
    { type: "category.add", id: "food", categoryId: "food", name: "Food" },
  ];
  for (const command of setup) book = execute(book, "owner", command);
  book = execute(
    book,
    "owner",
    {
      type: "transaction.upsert",
      id: "purchase",
      transactionId: "purchase",
      accountId: "checking",
      date: "2026-10-10",
      payee: "Coffee",
      amount: -2500,
      categoryId: "gifts",
      status,
      reviewed: false,
      ...(source === "bank" ? { providerId: "bank-purchase" } : {}),
    },
    source === "bank" ? "provider" : "user",
  );
  return execute(
    book,
    "owner",
    {
      type: "transaction.upsert",
      id: "refund",
      transactionId: "refund",
      accountId: "checking",
      date: "2026-10-11",
      payee: "Coffee refund",
      amount: 1000,
      categoryId: "gifts",
      status,
      reviewed: false,
      ...(source === "bank" ? { providerId: "bank-refund" } : {}),
    },
    source === "bank" ? "provider" : "user",
  );
}

for (const scenario of scenarios) {
  void test(`approval can be repeated for ${scenario.status} ${scenario.source} transactions without changing their money`, () => {
    let book = purchaseAndRefund(scenario);
    for (const id of ["approve", "approve-again"]) {
      book = execute(book, "owner", {
        type: "transaction.approve",
        id,
        transactionIds: ["purchase", "refund"],
      });
      const view = projectBook(book, "owner", "2026-10");
      assert.deepEqual(
        view.budget.transactions
          .filter(({ id }) => ["purchase", "refund"].includes(id))
          .map(({ id, reviewed, amount, status }) => ({
            id,
            reviewed,
            amount,
            status,
          })),
        [
          {
            id: "purchase",
            reviewed: true,
            amount: -2500,
            status: scenario.status,
          },
          {
            id: "refund",
            reviewed: true,
            amount: 1000,
            status: scenario.status,
          },
        ],
      );
      assert.equal(
        view.accounts.find(({ id }) => id === "checking")!.balance,
        scenario.status === "pending" ? 97_500 : 98_500,
      );
    }
  });
}

void test("F4: changed opening history is not recordable even without a prose error", async () => {
  const { transactionActions } =
    await import("../../src/components/transactions/transaction-actions");
  const book = purchaseAndRefund({ source: "manual", status: "posted" });
  const item = {
    eligibility: "opening_snapshot_changed" as const,
    connectionId: "bank",
    logicalId: "opening",
    fingerprint: "a".repeat(64),
    providerAccountId: "provider",
    accountId: "checking",
    date: "2026-10-10",
    payee: "Opening history",
    amount: -2500,
    pending: false,
    removed: false,
    needsMatchReview: false,
    error: null,
    history: [],
    reviewEvidence: [],
    quarantined: false,
    categoryName: null,
    categoryId: undefined,
    transactionId: undefined,
  };
  const view = projectBook(book, "owner", "2026-10");
  const actions = transactionActions(view, item);
  assert.equal(actions.edit, null);
  assert.equal(actions.select, false);
  assert.equal(actions.approve, false);
  assert.equal(actions.enter, false);
  assert.equal(
    transactionActions(view, { ...item, eligibility: "eligible" as const })
      .approve,
    true,
  );
});
