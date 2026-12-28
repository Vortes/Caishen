import assert from "node:assert/strict";
import test from "node:test";
import { createBook, execute, type Command } from "../../src/domain/engine";
import { budgetDay } from "../../src/domain/calendar-date";
import { prepareUserCommand } from "../../src/domain/user-command";

const now = new Date("2026-11-01T01:00:00Z");
const budget = createBook("alice", "Alice", "2026-10").budgets.alice!;

void test("client and server command preparation respect the budget's local day", () => {
  assert.equal(budgetDay("America/Los_Angeles", now), "2026-10-31");
  assert.equal(budgetDay("Asia/Tokyo", now), "2026-11-01");
  const command: Command = {
    type: "account.add",
    id: "opening",
    accountId: "cash",
    name: "Cash",
    kind: "cash",
    openingBalance: 100_000,
    date: "2026-11-01",
  };
  const original = structuredClone(command);
  assert.throws(
    () => prepareUserCommand(budget, command, now),
    /Record confirmed activity on or before today/,
  );
  assert.deepEqual(
    prepareUserCommand(
      { ...budget, settings: { ...budget.settings, timezone: "Asia/Tokyo" } },
      command,
      now,
    ),
    command,
  );
  const undated: Command = { ...command, date: undefined };
  const undatedOriginal = structuredClone(undated);
  assert.throws(
    () =>
      prepareUserCommand({ ...budget, startMonth: "2026-11" }, undated, now),
    /Record confirmed activity on or before today/,
  );
  const opening = prepareUserCommand(budget, undated, now);
  const book = execute(
    createBook("alice", "Alice", "2026-10"),
    "alice",
    opening,
  );
  assert.equal(book.budgets.alice!.accounts[0]!.date, "2026-10-01");
  assert.deepEqual(command, original);
  assert.deepEqual(undated, undatedOriginal);
});

void test("snoozing uses the real local month and preserves the requested budget month", () => {
  const command: Command = {
    type: "target.snooze",
    id: "snooze",
    categoryId: "groceries",
    month: "2026-11",
    currentMonth: "2026-11",
    snoozed: true,
  };
  assert.deepEqual(prepareUserCommand(budget, command, now), {
    ...command,
    currentMonth: "2026-10",
  });
  assert.equal(command.currentMonth, "2026-11");
});

void test("an account's status changes on or before today in the budget's timezone", () => {
  const command: Command = {
    type: "account.status",
    id: "archive",
    accountId: "cash",
    status: "archived",
    date: "2026-11-01",
  };
  assert.throws(
    () => prepareUserCommand(budget, command, now),
    /Record confirmed activity on or before today/,
  );
  assert.deepEqual(
    prepareUserCommand(budget, { ...command, date: "2026-10-31" }, now),
    { ...command, date: "2026-10-31" },
  );
});
