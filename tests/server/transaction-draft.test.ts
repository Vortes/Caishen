import assert from "node:assert/strict";
import test from "node:test";
import { READY_TO_ASSIGN } from "../../src/domain/transfers";
import { bankImport } from "./bank-import-fixture";
import type { CommandInput } from "../domain/fixtures/command";

import { createBook, execute, projectBook } from "../../src/domain/engine";
import {
  assertTransactionDraftCurrent,
  buildTransactionDraftCommand,
  createTransactionDraft,
  TransactionDraftError,
  type TransactionDraft,
} from "../../src/components/transactions/transaction-draft";

const month = "2026-10";
const date = "2026-10-10";

function fixture() {
  let book = createBook("alan", "Alan", month);
  let sequence = 0;
  const run = (command: CommandInput) => {
    book = execute(book, "alan", { ...command, id: `setup-${++sequence}` });
  };
  run({
    type: "account.add",
    accountId: "checking",
    name: "Checking",
    kind: "cash",
    openingBalance: 100_000,
    date: `${month}-01`,
  });
  run({ type: "category.add", categoryId: "food", name: "Food" });
  run({ type: "assign", categoryId: "food", month, amount: 10_000 });
  const view = () => projectBook(book, "alan", month);
  const draft = (changes: Partial<TransactionDraft> = {}) => ({
    ...createTransactionDraft(view(), month),
    date,
    payee: "Market",
    categoryId: "food",
    outflow: "25.01",
    ...changes,
  });
  const build = (
    value: TransactionDraft,
    transaction?: ReturnType<typeof view>["budget"]["transactions"][number],
  ) =>
    buildTransactionDraftCommand({
      draft: value,
      view: view(),
      transaction,
      operationId: `draft-${++sequence}`,
      entityId: `transaction-${sequence}`,
    });
  const save = (...args: Parameters<typeof build>) => {
    const command = build(...args);
    book = execute(book, "alan", command);
    return view().budget.transactions.find(
      (item) => item.id === command.transactionId,
    )!;
  };
  return {
    view,
    draft,
    build,
    save,
    run,
    get book() {
      return book;
    },
  };
}

void test("inline outflows retain exact cents in account and envelope balances", () => {
  const setup = fixture();
  setup.save(setup.draft());
  assert.equal(setup.view().cash, 97_499);
  assert.equal(setup.view().personalSpending, 2_501);
  assert.equal(
    setup.view().categories.find((item) => item.id === "food")?.available,
    7_499,
  );
  setup.save(setup.draft({ payee: "One cent", outflow: ".01" }));
  assert.equal(setup.view().cash, 97_498);
  assert.equal(setup.view().personalSpending, 2_502);
});

void test("a transaction entered by hand needs no review", () => {
  const setup = fixture();
  const entered = setup.save(setup.draft());
  assert.equal(entered.reviewed, true);
  assert.equal(
    setup.view().budget.transactions.filter((item) => !item.reviewed).length,
    0,
  );
});

void test("cash income enters Ready to Assign while a categorized inflow refunds spending", () => {
  const setup = fixture();
  const income = setup.save(
    setup.draft({
      payee: "Earnings",
      outflow: "",
      inflow: "10.01",
      categoryId: READY_TO_ASSIGN,
    }),
  );
  assert.equal(income.kind, "income");
  assert.equal(setup.view().readyToAssign, 91_001);
  setup.save(setup.draft({ outflow: "10.00" }));
  const refund = setup.save(
    setup.draft({ payee: "Refund", outflow: "", inflow: "2.50" }),
  );
  assert.equal(refund.kind, "refund");
  assert.equal(setup.view().cash, 100_251);
  assert.equal(setup.view().personalSpending, 750);
  assert.equal(
    setup.view().categories.find((item) => item.id === "food")?.available,
    9_250,
  );
  assert.equal(setup.view().readyToAssign, 91_001);
});

void test("invalid dual, signed, zero, unreadable, and unsafe amounts never change the ledger", () => {
  const setup = fixture();
  const before = structuredClone(setup.book);
  const dual = "Enter an outflow or an inflow, not both.";
  for (const [changes, problem] of [
    [{ inflow: "5.00" }, dual],
    [{ outflow: "-5.00" }, "Enter an amount above zero."],
    [{ outflow: "0.00" }, "Enter an amount above zero."],
    [{ outflow: "1.00+" }, "Enter an amount, such as 84.20 or 600+150."],
    [{ outflow: "90071992547409.92" }, "That amount is too large."],
  ] as const) {
    assert.throws(
      () => setup.save(setup.draft(changes)),
      (error) => {
        assert.ok(error instanceof TransactionDraftError);
        assert.equal(error.fields.outflow, problem);
        if ("inflow" in changes) assert.equal(error.fields.inflow, dual);
        return true;
      },
    );
  }
  assert.deepEqual(setup.book, before);
});

void test("calendar, budget start, and future dates are validated", (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-10-21T01:00:00Z"),
  });
  const setup = fixture();
  const expectDateError = (date: string, message: string) =>
    assert.throws(
      () => setup.save(setup.draft({ date })),
      (error) =>
        error instanceof TransactionDraftError && error.fields.date === message,
    );
  expectDateError("2026-02-31", "Enter a valid transaction date.");
  expectDateError(
    "2026-09-30",
    "The transaction date must be on or after the budget start.",
  );
  setup.run({
    type: "account.add",
    accountId: "new-account",
    name: "New account",
    kind: "cash",
    openingBalance: 0,
    date: "2026-10-15",
  });
  assert.equal(
    setup.save(setup.draft({ accountId: "new-account", date: "2026-10-10" }))
      .date,
    "2026-10-10",
  );
  // The UTC clock is already on the 21st, while Los Angeles is still on the 20th.
  assert.equal(
    setup.save(setup.draft({ date: "2026-10-20" })).date,
    "2026-10-20",
  );
  expectDateError(
    "2026-10-21",
    "The transaction date must be today or earlier.",
  );
});

void test("a competing category and payee edit blocks the engine's stale no-op path", () => {
  const setup = fixture();
  const original = setup.save(setup.draft());
  const draft = {
    ...createTransactionDraft(setup.view(), month, original),
    payee: "My correction",
  };
  setup.run({ type: "category.add", categoryId: "dining", name: "Dining" });
  setup.run({
    type: "transaction.upsert",
    transactionId: original.id,
    accountId: original.accountId,
    date: original.date,
    amount: original.amount,
    status: original.status,
    categoryId: "dining",
    payee: "Concurrent merchant",
    revision: original.revision + 1,
  });
  const latest = setup
    .view()
    .budget.transactions.find((item) => item.id === original.id)!;
  const command = setup.build(draft, original);
  const unguarded = execute(setup.book, "alan", command);
  const silentlyUnchanged = projectBook(
    unguarded,
    "alan",
    month,
  ).budget.transactions.find((item) => item.id === original.id)!;
  assert.equal(command.revision, latest.revision);
  assert.equal(silentlyUnchanged.payee, "Concurrent merchant");
  assert.equal(silentlyUnchanged.categoryId, "dining");
  assert.equal(silentlyUnchanged.history.length, latest.history.length);
  assert.throws(() => assertTransactionDraftCurrent(original, latest), {
    message:
      "This transaction changed in another session. Close this editor and reopen it to review the latest values.",
  });
  assert.throws(() =>
    assertTransactionDraftCurrent(original, latest, command.id),
  );
});

void test("only the last saved operation allows an unchanged ambiguous edit replay", () => {
  const setup = fixture();
  const original = setup.save(setup.draft());
  const command = setup.build(
    {
      ...createTransactionDraft(setup.view(), month, original),
      payee: "Corrected merchant",
    },
    original,
  );
  const committed = execute(setup.book, "alan", command);
  const latest = projectBook(committed, "alan", month).budget.transactions.find(
    (item) => item.id === original.id,
  )!;
  assert.equal(latest.revision, original.revision + 1);
  assert.doesNotThrow(() =>
    assertTransactionDraftCurrent(original, latest, command.id),
  );
  const replayed = execute(committed, "alan", command);
  assert.deepEqual(replayed, committed);
  assert.throws(() =>
    assertTransactionDraftCurrent(original, latest, "different-operation"),
  );
  const superseded = execute(committed, "alan", {
    ...command,
    id: "later-operation",
    payee: "A later correction",
    revision: latest.revision + 1,
  });
  const newer = projectBook(superseded, "alan", month).budget.transactions.find(
    (item) => item.id === original.id,
  )!;
  assert.throws(() =>
    assertTransactionDraftCurrent(original, newer, command.id),
  );
});

void test("a removed or missing edited transaction cannot be saved", () => {
  const setup = fixture();
  const original = setup.save(setup.draft());
  assert.doesNotThrow(() => assertTransactionDraftCurrent());
  assert.doesNotThrow(() => assertTransactionDraftCurrent(original, original));
  assert.throws(() => assertTransactionDraftCurrent(original));
  setup.run({ type: "transaction.remove", transactionId: original.id });
  const removed = setup
    .view()
    .budget.transactions.find((item) => item.id === original.id)!;
  assert.equal(removed.removed, true);
  assert.throws(() => assertTransactionDraftCurrent(original, removed));
  assert.throws(() =>
    assertTransactionDraftCurrent(
      original,
      removed,
      removed.history.at(-1)?.operationId,
    ),
  );
});

void test("an ambiguously committed new entry cannot fall back to its old category", () => {
  const setup = fixture();
  const draft = setup.draft();
  const originalCommand = buildTransactionDraftCommand({
    draft,
    view: setup.view(),
    operationId: "ambiguous-create",
    entityId: "new-entry",
  });
  const committed = execute(setup.book, "alan", originalCommand);
  const view = projectBook(committed, "alan", month);
  const latest = view.budget.transactions.find(
    (item) => item.id === originalCommand.transactionId,
  )!;
  assert.doesNotThrow(() =>
    assertTransactionDraftCurrent(undefined, latest, originalCommand.id),
  );
  assert.deepEqual(execute(committed, "alan", originalCommand), committed);

  const changedCommand = buildTransactionDraftCommand({
    draft: {
      ...draft,
      payee: "Earnings",
      categoryId: READY_TO_ASSIGN,
      outflow: "",
      inflow: "100.00",
    },
    view,
    operationId: "changed-create",
    entityId: originalCommand.transactionId,
  });
  const unguarded = execute(committed, "alan", changedCommand);
  const incorrect = projectBook(
    unguarded,
    "alan",
    month,
  ).budget.transactions.find((item) => item.id === latest.id)!;
  assert.equal(changedCommand.categoryId, undefined);
  assert.equal(incorrect.kind, "refund");
  assert.equal(incorrect.categoryId, "food");
  assert.throws(() => assertTransactionDraftCurrent(undefined, latest), {
    message:
      "This transaction was already saved. Close this editor and reopen it to review the latest values.",
  });
  assert.throws(() =>
    assertTransactionDraftCurrent(undefined, latest, changedCommand.id),
  );
});

void test("a removed newly created entry never permits an ambiguous create retry", () => {
  const setup = fixture();
  const created = setup.save(setup.draft());
  setup.run({ type: "transaction.remove", transactionId: created.id });
  const removed = setup
    .view()
    .budget.transactions.find((item) => item.id === created.id)!;
  assert.equal(removed.removed, true);
  assert.throws(() =>
    assertTransactionDraftCurrent(
      undefined,
      removed,
      created.history.at(-1)?.operationId,
    ),
  );
  assert.throws(() =>
    assertTransactionDraftCurrent(
      undefined,
      removed,
      removed.history.at(-1)?.operationId,
    ),
  );
});

void test("categorizing bank imports previews pending approval separately from posted review", async () => {
  const { prepareTransactionCategories } =
    await import("../../src/components/transactions/transaction-category");
  const { importRowId } =
    await import("../../src/components/transactions/import-draft");
  const setup = fixture();
  for (const pending of [false, true]) {
    const imported = bankImport({
      logicalId: "purchase",
      date,
      payee: "Market",
      pending,
      history: [],
    });
    const [change] = prepareTransactionCategories(
      setup.view(),
      [imported],
      [importRowId(imported)],
      "food",
    );
    const preview = projectBook(
      execute(setup.book, "alan", change!.command),
      "alan",
      month,
    );
    const purchase = preview.budget.transactions.find(
      ({ payee }) => payee === "Market",
    )!;
    assert.equal(purchase.reviewed, pending);
    assert.equal(purchase.cleared, !pending);
    assert.equal(
      preview.categories.find(({ id }) => id === "food")!.available,
      8000,
    );
  }
});
