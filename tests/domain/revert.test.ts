import assert from "node:assert/strict";
import test from "node:test";
import {
  AccountingError,
  addMember,
  createBook,
  executeWithChanges,
  ledgerCommandSchema,
  type Book,
  type Command,
} from "../../src/domain/engine";
import {
  applyChangeSet,
  changeSetVisibleTo,
  changesOnlyBudgetOf,
  composeChangeSets,
  executeRevert,
  revert,
  rowsIn,
  stampChangeSet,
  toRowSet,
} from "../../src/domain/change-sets";
import {
  bookToRows,
  orphanRows,
  rowKey,
  rowOwner,
  rowsToBook,
  rowsToPersonalLedger,
  rowVisibleTo,
  sameJson,
  type ChangeSet,
  type RowSet,
} from "../../src/domain/rows";
import { storedBook } from "../change-set-oracle";
import { buildCommandCorpus, type CorpusStep } from "./fixtures/command-corpus";

const corpus = buildCommandCorpus();
// The corpus written step by step as the server would: each change set
// stamped with the next revision and applied to the stored rows.
type Written = CorpusStep & {
  stamped: ChangeSet;
  rowsBefore: RowSet;
  rowsAfter: RowSet;
};
const written: Written[] = [];
let stored = toRowSet(bookToRows(corpus.steps[0]!.before));
for (const [index, step] of corpus.steps.entries()) {
  const stamped = stampChangeSet(step.changeSet, index + 1, stored);
  const rowsAfter = applyChangeSet(stored, stamped);
  written.push({ ...step, stamped, rowsBefore: stored, rowsAfter });
  stored = rowsAfter;
}
const final = stored;
const find = (type: Command["type"]) =>
  written.find((step) => step.command.type === type)!;
const revertOf = (step: CorpusStep, id = `undo-${step.command.id}`) => ({
  type: "revert" as const,
  id,
  targetOperationId: step.command.id,
});
const sameBook = (actual: unknown, expected: Book) =>
  sameJson(actual, storedBook(expected));
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof AccountingError, String(error));
    return error.message;
  }
  return "allowed";
};

void test("applying each stamped change set to stored rows rebuilds every book", () => {
  for (const step of written)
    assert.ok(
      sameBook(rowsToBook(rowsIn(step.rowsAfter)), step.after),
      `${step.command.type} (${step.command.id})`,
    );
  const created = find("account.add").stamped;
  assert.ok(created.before.length > 0);
  assert.ok(created.before.every((item) => item.revision === 0));
  const rename = find("category.rename");
  const previous = rename.rowsBefore.get("category")!.get("jordan/household")!;
  assert.ok(previous.revision > 0);
  assert.equal(rename.stamped.before[0]!.revision, previous.revision);
  assert.equal(rename.stamped.after[0]!.revision, written.indexOf(rename) + 1);
});

void test("every command can be undone right away and redone", () => {
  for (const step of written) {
    const undone = executeRevert(step.rowsAfter, revertOf(step), step.stamped);
    assert.ok(
      sameBook(undone.book, step.before),
      `undo ${step.command.type} (${step.command.id})`,
    );
    // The server stamps the undo and writes it before anything can redo it.
    const undo = stampChangeSet(
      undone.changeSet,
      step.stamped.revision + 1,
      step.rowsAfter,
    );
    const redone = executeRevert(
      applyChangeSet(step.rowsAfter, undo),
      {
        type: "revert",
        id: `redo-${step.command.id}`,
        targetOperationId: undo.operationId,
      },
      undo,
    );
    assert.ok(
      sameBook(redone.book, step.after),
      `redo ${step.command.type} (${step.command.id})`,
    );
  }
});

void test("an undo is refused when a row it restores changed since, including by the partner", () => {
  // Jordan edited the partner entry Alex's purchase shares.
  const shared = written.find(
    (item) =>
      item.command.type === "transaction.upsert" &&
      item.command.transactionId === "market",
  )!;
  assert.match(
    refusal(() => executeRevert(final, revertOf(shared), shared.stamped)),
    /changed again since/,
  );
  // Moving the transfer again changed the rows the first save wrote.
  const firstSave = written.find(
    (item) =>
      item.command.type === "transaction.upsert" &&
      item.command.transactionId === "move" &&
      item.command.transferAccountId === "savings",
  )!;
  assert.match(
    refusal(() => executeRevert(final, revertOf(firstSave), firstSave.stamped)),
    /changed again since/,
  );
  // Nothing has touched the expected income since it was set.
  const income = find("income.expect");
  const undone = executeRevert(final, revertOf(income), income.stamped);
  assert.ok("budgets" in undone.book);
  assert.equal(undone.book.budgets.alex!.expectedIncome["2026-02"], undefined);
});

void test("an undo is refused when later changes depend on what it removes", () => {
  // Rent has assignments made after it was added.
  const rent = written.find(
    (step) =>
      step.command.type === "category.add" &&
      step.command.categoryId === "rent",
  )!;
  assert.match(
    refusal(() => executeRevert(final, revertOf(rent), rent.stamped)),
    /later changes depend on it/,
  );
  // The loan has payments recorded after it was added, which would be left
  // without their loan.
  const loan = find("loan.add");
  assert.deepStrictEqual(
    [
      ...new Set(
        orphanRows(rowsIn(revert(final, loan.stamped, "undo").rows)).map(
          (row) => row.table,
        ),
      ),
    ],
    ["loanRate", "loanPayment"],
  );
  assert.match(
    refusal(() => executeRevert(final, revertOf(loan), loan.stamped)),
    /later changes depend on it/,
  );
  // An undo runs only against the operation it names.
  assert.match(
    refusal(() =>
      executeRevert(final, revertOf(find("income.expect")), loan.stamped),
    ),
    /Undo access denied/,
  );
});

void test("a partner's browser undoes on its own rows like the server", () => {
  let compared = 0;
  for (const step of written) {
    if (Object.keys(step.before.budgets).length !== 2) continue;
    const viewer = step.actorId;
    const visible = (set: RowSet) =>
      toRowSet(rowsIn(set).filter((row) => rowVisibleTo(row, viewer)));
    const server = executeRevert(step.rowsAfter, revertOf(step), step.stamped);
    const browser = executeRevert(
      visible(step.rowsAfter),
      revertOf(step),
      step.stamped,
      viewer,
    );
    assert.ok(
      sameJson(browser.book, rowsToPersonalLedger(rowsIn(server.rows), viewer)),
      `${step.command.type} (${step.command.id})`,
    );
    compared++;
  }
  assert.ok(compared > 15);
});

void test("a browser receives only its own rows of a change set", () => {
  const shared = find("partner.settle").stamped;
  for (const viewer of ["alex", "jordan"]) {
    const visible = changeSetVisibleTo(shared, viewer);
    const leg = `${viewer}/market-settlement:${viewer}:leg`;
    for (const rows of [visible.before, visible.after]) {
      assert.deepEqual(
        rows.map(({ table, id }) => [table, id]),
        [
          ["transaction", leg],
          ["transactionHistory", `${leg}/0`],
          ["partnerSettlement", "market-settlement"],
        ],
      );
    }
  }
});

void test("the ledger schema accepts engine and revert commands and requires a revert target", () => {
  assert.deepStrictEqual(
    ledgerCommandSchema.parse({
      type: "revert",
      id: "undo-1",
      targetOperationId: "corpus-1",
    }),
    { type: "revert", id: "undo-1", targetOperationId: "corpus-1" },
  );
  assert.equal(
    ledgerCommandSchema.parse(corpus.steps[0]!.command).type,
    "account.add",
  );
  assert.throws(() =>
    ledgerCommandSchema.parse({ type: "revert", id: "undo-1" }),
  );
});

// The household written one command at a time, as the server writes it.
function writer(book: Book) {
  let rows = toRowSet(bookToRows(book));
  let revision = 0;
  const operations = new Map<string, ChangeSet>();
  const write = (changeSet: ChangeSet) => {
    const stamped = stampChangeSet(changeSet, ++revision, rows);
    rows = applyChangeSet(rows, stamped);
    operations.set(stamped.operationId, stamped);
    return stamped;
  };
  return {
    run: (actorId: string, command: Command) =>
      write(
        executeWithChanges(rowsToBook(rowsIn(rows)), actorId, command)
          .changeSet,
      ),
    undo: (id: string, targetOperationId: string) =>
      write(
        executeRevert(
          rows,
          { type: "revert", id, targetOperationId },
          operations.get(targetOperationId)!,
        ).changeSet,
      ),
    book: () => rowsToBook(rowsIn(rows)),
  };
}

void test("undoing two changes to the same row one after the other restores each in turn", () => {
  const household = writer(
    addMember(
      createBook("alex", "Alex", "2026-09"),
      "jordan",
      "Jordan",
      "2026-09",
    ),
  );
  household.run("alex", {
    type: "income.expect",
    id: "first",
    month: "2026-10",
    amount: 100,
  });
  household.run("alex", {
    type: "income.expect",
    id: "second",
    month: "2026-10",
    amount: 200,
  });
  household.undo("undo-second", "second");
  assert.equal(household.book().budgets.alex!.expectedIncome["2026-10"], 100);
  // The row's revision moved, but it holds what "first" wrote again.
  household.undo("undo-first", "first");
  assert.equal(
    household.book().budgets.alex!.expectedIncome["2026-10"],
    undefined,
  );
  // Redo is the undo of an undo, in the same order.
  household.undo("redo-first", "undo-first");
  household.undo("redo-second", "undo-second");
  assert.equal(household.book().budgets.alex!.expectedIncome["2026-10"], 200);
});

void test("composed change sets keep each row's first prior content and last content", () => {
  const household = executeWithChanges(
    createBook("alex", "Alex", "2026-09"),
    "alex",
    {
      type: "category.add",
      id: "add",
      categoryId: "food",
      name: "Food",
    },
  ).book;
  const first = executeWithChanges(household, "alex", {
    type: "category.rename",
    categoryId: "food",
    id: "rename",
    name: "Groceries",
  });
  const second = executeWithChanges(first.book, "alex", {
    type: "income.expect",
    id: "income",
    month: "2026-10",
    amount: 100,
  });
  const third = executeWithChanges(second.book, "alex", {
    type: "income.expect",
    id: "clear",
    month: "2026-10",
    amount: null,
  });
  const last = executeWithChanges(third.book, "alex", {
    type: "category.rename",
    categoryId: "food",
    id: "rename-again",
    name: "Market",
  });
  const composed = composeChangeSets("batch", [
    first.changeSet,
    second.changeSet,
    third.changeSet,
    last.changeSet,
  ]);
  assert.equal(composed.operationId, "batch");
  assert.deepEqual(composed.before, first.changeSet.before);
  assert.deepEqual(composed.after, last.changeSet.after);
  const rows = toRowSet(bookToRows(household));
  assert.ok(
    sameJson(
      rowsToBook(rowsIn(applyChangeSet(rows, composed))),
      storedBook(last.book),
    ),
  );
});

void test("only a change set confined to the actor's own budget can be re-run on a newer revision", () => {
  const own = find("income.expect").stamped;
  assert.ok(changesOnlyBudgetOf(own, "alex"));
  assert.ok(!changesOnlyBudgetOf(own, "jordan"));
  for (const actor of ["alex", "jordan"]) {
    assert.equal(
      changesOnlyBudgetOf(find("partner.settle").stamped, actor),
      false,
    );
    assert.equal(
      changesOnlyBudgetOf(find("partner.request").stamped, actor),
      false,
    );
  }
  assert.equal(rowOwner({ table: "member", id: rowKey("alex") }), null);
});
