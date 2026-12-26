import assert from "node:assert/strict";
import test from "node:test";
import {
  createBook,
  execute,
  personalLedger,
  projectBook,
  type Book,
  type Command,
} from "../../src/domain/engine";
import {
  bookToRows,
  foldAssignments,
  personalLedgerToRows,
  rowKey,
  rowKeyParts,
  rowsToBook,
  rowsToPersonalLedger,
  rowVisibleTo,
  tableNames,
  type WireRow,
} from "../../src/domain/rows";
import { rowDataSchemas, rowIssues } from "../../src/domain/row-schemas";
import { storedBook } from "../change-set-oracle";
import { buildRowBooks } from "./fixtures/row-books";
import { monthAfter, syntheticBook } from "./fixtures/synthetic-book";

// Stored JSON has no undefined fields, so comparisons go through JSON.
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const { books: sharedBooks, seed, sample, corpus } = buildRowBooks();
const books: [string, Book][] = [
  ...sharedBooks,
  ...[1, 2].map((value): [string, Book] => [
    `edge ${value}`,
    syntheticBook({
      seed: value,
      startMonth: "2025-11",
      months: 12,
      transactionsPerMonth: 15,
      assignmentsPerMonth: 8,
      edge: true,
    }),
  ]),
];

void test("every book round-trips through rows", () => {
  const filled = new Set<string>();
  for (const [name, book] of books) {
    const rows = bookToRows(book);
    for (const row of rows) filled.add(row.table);
    assert.deepStrictEqual(
      json(rowsToBook(rows)),
      json(storedBook(book)),
      name,
    );
    assert.ok(
      rows.every((row) => !row.deleted && row.revision === 0),
      name,
    );
    assert.deepStrictEqual(json(rows), rows, `${name}: rows are plain JSON`);
  }
  // Bank import rows come from the server's import state, not the engine,
  // and standing rules are no longer kept.
  assert.deepStrictEqual(
    tableNames.filter((table) => !filled.has(table)),
    ["rule", "bankImport"],
  );
});

void test("rows keep each collection's order in explicit sort columns", () => {
  const rows = bookToRows(corpus.book);
  // Groups are listed newest first; their sort counts up from the oldest.
  assert.deepStrictEqual(corpus.book.budgets.alex!.groups, ["Fun", "Bills"]);
  assert.deepStrictEqual(
    rows
      .filter((row) => row.table === "categoryGroup")
      .map(({ data }) => [data?.name, data?.sort]),
    [
      ["Fun", 1],
      ["Bills", 0],
      // Reordering, or moving a category between groups, stores every
      // group, including those known only through their categories.
      ["Everyday", 2],
      ["People", 1],
      ["Home", 0],
    ],
  );
  // Rows given in any order build the same book.
  const shuffled = [...rows].reverse();
  assert.deepStrictEqual(
    json(rowsToBook(shuffled)),
    json(storedBook(corpus.book)),
  );
});

void test("stored standing rules still read and are left out of every budget", () => {
  const rows = bookToRows(corpus.book);
  const rule: WireRow = {
    table: "rule",
    id: rowKey("alex", "dining-covers-food"),
    revision: 3,
    deleted: false,
    data: {
      id: "dining-covers-food",
      fromCategoryId: "dining",
      toCategoryId: "food",
      enabled: true,
      userId: "alex",
      sort: 0,
    },
  };
  assert.ok(rowDataSchemas.rule.safeParse(rule.data).success);
  assert.deepStrictEqual(
    json(rowsToBook([...rows, rule])),
    json(rowsToBook(rows)),
  );
  const visible = [...rows, rule].filter((row) => rowVisibleTo(row, "alex"));
  assert.deepStrictEqual(
    json(rowsToPersonalLedger(visible, "alex")),
    json(
      rowsToPersonalLedger(
        visible.filter((row) => row !== rule),
        "alex",
      ),
    ),
  );
});

void test("assignments fold to one per month and category, summing their amounts", () => {
  const assignments = [
    { id: "first", categoryId: "food", month: "2026-10", amount: 100 },
    { id: "rent", categoryId: "rent", month: "2026-10", amount: 500 },
    { id: "second", categoryId: "food", month: "2026-10", amount: 250 },
    { id: "november", categoryId: "food", month: "2026-11", amount: 75 },
  ];
  assert.deepStrictEqual(foldAssignments(assignments), [
    { id: "first", categoryId: "food", month: "2026-10", amount: 350 },
    { id: "rent", categoryId: "rent", month: "2026-10", amount: 500 },
    { id: "november", categoryId: "food", month: "2026-11", amount: 75 },
  ]);
  assert.equal(assignments[0]!.amount, 100);
});

void test("rows keep the original assignment IDs on both sides of overspending coverage", () => {
  const assignments = bookToRows(sample).filter(
    (row) => row.table === "assignment",
  );
  const dining = assignments.find((row) => row.id === "alex/dining/2026-10");
  const emergency = assignments.find(
    (row) => row.id === "alex/emergency/2026-10",
  );
  assert.equal(dining?.data?.id, "dev-seed:235");
  assert.equal(dining?.data?.amount, 48_479);
  assert.equal(emergency?.data?.id, "dev-seed:243");
  assert.equal(emergency?.data?.amount, 26_521);
});

void test("row ids join key parts unambiguously", () => {
  for (const parts of [
    ["alex", "card:visa"],
    ["a/b", "c%2Fd", "%", "/"],
    ["2026-01", ""],
  ])
    assert.deepStrictEqual(rowKeyParts(rowKey(...parts)), parts);
  assert.notEqual(rowKey("a/b", "c"), rowKey("a", "b/c"));
});

void test("a partner's personal ledger from rows equals the one built from the household", () => {
  let compared = 0;
  for (const [name, book] of books) {
    if (Object.keys(book.budgets).length !== 2) continue;
    const rows = bookToRows(book);
    for (const userId of Object.keys(book.budgets)) {
      const visible = rows.filter((row) => rowVisibleTo(row, userId));
      const ledger = rowsToPersonalLedger(visible, userId);
      assert.deepStrictEqual(
        json(ledger),
        json(personalLedger(storedBook(book), userId)),
        `${name}, ${userId}`,
      );
      // The browser's rows rebuild the same ledger.
      assert.deepStrictEqual(
        json(rowsToPersonalLedger(personalLedgerToRows(ledger), userId)),
        json(ledger),
        `${name}, ${userId}: personal rows round trip`,
      );
      compared++;
    }
  }
  assert.ok(compared >= 40);
});

void test("projections from a personal ledger built from rows match the household's to the cent", () => {
  for (const [name, book] of [
    ["development seed", seed.book],
    ["corpus", corpus.book],
  ] as const)
    for (const userId of Object.keys(book.budgets)) {
      const ledger = rowsToPersonalLedger(bookToRows(book), userId);
      const first = book.budgets[userId]!.startMonth;
      for (
        let month = first;
        month <= "2026-12";
        month = monthAfter(month, 1)
      ) {
        const expected: Partial<ReturnType<typeof projectBook>> = projectBook(
          book,
          userId,
          month,
        );
        delete expected.audit;
        const { audit, ...actual } = projectBook(ledger, userId, month);
        assert.deepStrictEqual(audit, []);
        assert.deepStrictEqual(
          json(actual),
          json(expected),
          `${name}, ${userId}, ${month}`,
        );
      }
    }
});

void test("a partner's browser rows hold none of the other partner's budget", () => {
  const rows = bookToRows(corpus.book).filter((row) =>
    rowVisibleTo(row, "jordan"),
  );
  assert.ok(rows.some((row) => row.table === "account"));
  assert.ok(rows.some((row) => row.table === "partnerEntry"));
  const shared = [
    "member",
    "partnerEntry",
    "partnerSettlement",
    "partnerRequest",
  ];
  for (const row of rows) {
    if (shared.includes(row.table)) continue;
    assert.equal(rowKeyParts(row.id)[0], "jordan", row.id);
    assert.ok(row.data && "userId" in row.data, row.id);
    assert.equal(row.data.userId, "jordan", row.id);
  }
  const text = JSON.stringify(rows);
  for (const secret of ["Checking", "Savings", "Visa", "Brokerage", "car-loan"])
    assert.ok(!text.includes(secret), secret);
});

void test("rows sharing an id are refused rather than silently merged", () => {
  const book = json(corpus.book);
  book.budgets.alex!.accounts.push(book.budgets.alex!.accounts[0]!);
  assert.throws(() => bookToRows(book), /Two account rows share the id/);
});

void test("a split transaction stores each line as its own row and reads back whole", () => {
  let book = createBook("alan", "Alan", "2026-10");
  const commands: Command[] = [
    {
      type: "account.add",
      id: "op-1",
      accountId: "checking",
      name: "Checking",
      kind: "cash",
      openingBalance: 100_000,
    },
    {
      type: "category.add",
      id: "op-2",
      categoryId: "groceries",
      name: "Groceries",
    },
    {
      type: "category.add",
      id: "op-3",
      categoryId: "household",
      name: "Household",
    },
    {
      type: "transaction.upsert",
      id: "op-4",
      transactionId: "costco",
      accountId: "checking",
      date: "2026-10-10",
      amount: -20_000,
      payee: "Costco",
      lines: [
        { lineId: "food", categoryId: "groceries", amount: -15_000 },
        { lineId: "paper", categoryId: "household", amount: -5_000 },
      ],
    },
  ];
  for (const command of commands) book = execute(book, "alan", command);
  const rows = bookToRows(book);
  assert.deepStrictEqual(
    rows
      .filter((row) => row.table === "transactionLine")
      .map((row) => [row.id, row.data]),
    [
      [
        "alan/costco/food",
        {
          userId: "alan",
          transactionId: "costco",
          id: "food",
          categoryId: "groceries",
          amount: -15_000,
          sort: 0,
        },
      ],
      [
        "alan/costco/paper",
        {
          userId: "alan",
          transactionId: "costco",
          id: "paper",
          categoryId: "household",
          amount: -5_000,
          sort: 1,
        },
      ],
    ],
  );
  const transaction = rows.find(
    (row) => row.table === "transaction" && row.id === "alan/costco",
  );
  assert.ok(transaction?.data);
  assert.equal("lines" in transaction.data, false);
  assert.deepStrictEqual(json(rowsToBook(rows)), json(storedBook(book)));
  assert.deepStrictEqual(
    rows.filter((row) => rowIssues(row) !== null),
    [],
  );
});
