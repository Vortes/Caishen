// Suites that preload this observer (ADR 0006) verify every emitted change
// set against full ledger snapshots, independently of the engine's diff.
import { inspect, isDeepStrictEqual } from "node:util";
import {
  observeChangeSets,
  type Book,
  type ChangeSetObserver,
} from "../src/domain/engine";
import {
  bookToRows,
  foldAssignments,
  personalLedgerToRows,
  rowsToBook,
  type ChangeSet,
  type WireRow,
} from "../src/domain/rows";
import {
  isPersonalLedger,
  type AccountingState,
} from "../src/domain/shared-ledger";

// Rows are cached per ledger object. A test that changes a ledger in place
// could leave its cached rows stale, so a failure is confirmed with fresh
// rows before it is reported.
const cache = new WeakMap<AccountingState, WireRow[]>();
function rowsOf(state: AccountingState, fresh: boolean): WireRow[] {
  let rows = fresh ? undefined : cache.get(state);
  if (!rows) {
    rows = isPersonalLedger(state)
      ? personalLedgerToRows(state)
      : bookToRows(state);
    cache.set(state, rows);
  }
  return rows;
}

// What rows hold of a book: everything but the audit, with assignments
// folded.
export function storedBook(book: Book): Book {
  return {
    ...book,
    budgets: Object.fromEntries(
      Object.entries(book.budgets).map(([userId, budget]) => [
        userId,
        { ...budget, assignments: foldAssignments(budget.assignments) },
      ]),
    ),
    audit: [],
  };
}

const key = (row: WireRow) => `${row.table} ${row.id}`;

function sameWireValue(left: unknown, right: unknown) {
  if (isDeepStrictEqual(left, right)) return true;
  if (left === undefined || right === undefined) return false;
  // Undefined object properties are absent from wire data.
  return isDeepStrictEqual(
    JSON.parse(JSON.stringify(left)),
    JSON.parse(JSON.stringify(right)),
  );
}

function snapshot(rows: WireRow[]) {
  return new Map(
    rows.filter((row) => !row.deleted).map((row) => [key(row), row.data]),
  );
}

export function changeSetProblems(
  before: AccountingState,
  after: AccountingState,
  changeSet: ChangeSet,
  fresh = false,
): string[] {
  const problems: string[] = [];
  const afterRows = rowsOf(after, fresh);
  const previous = snapshot(rowsOf(before, fresh));
  const current = snapshot(afterRows);
  const wanted = new Set([...previous.keys(), ...current.keys()]);
  for (const id of wanted)
    if (sameWireValue(previous.get(id), current.get(id))) wanted.delete(id);
  if (changeSet.before.length !== changeSet.after.length)
    problems.push("before and after differ in length");
  const reported = new Set<string>();
  changeSet.after.forEach((row, index) => {
    const prior = changeSet.before[index];
    if (!prior || key(prior) !== key(row))
      problems.push(`before and after are not the same row at ${index}`);
    if (reported.has(key(row))) problems.push(`reported twice: ${key(row)}`);
    reported.add(key(row));
    if (!wanted.has(key(row))) {
      problems.push(`extra: ${key(row)} did not change`);
      return;
    }
    for (const [side, actual, truth] of [
      ["before", prior, previous.get(key(row))],
      ["after", row, current.get(key(row))],
    ] as const)
      if (
        actual?.deleted !== (truth === undefined) ||
        !sameWireValue(actual.data, truth ?? null)
      )
        problems.push(
          `wrong ${side}: ${key(row)}\n  reported ${inspect(actual?.data, { depth: 4 })}\n  actual   ${inspect(truth ?? null, { depth: 4 })}`,
        );
  });
  for (const id of wanted)
    if (!reported.has(id)) problems.push(`missed: ${id}`);
  if (
    !isPersonalLedger(after) &&
    !problems.length &&
    !sameWireValue(rowsToBook(afterRows), storedBook(after))
  )
    problems.push("the book does not round-trip through its rows");
  return problems.length && !fresh
    ? changeSetProblems(before, after, changeSet, true)
    : problems;
}

let checked = 0;
const failures: string[] = [];

export const oracleChecks = () => checked;

/** Failures not yet reported, cleared as they are read. */
export function takeOracleFailures(): string[] {
  return failures.splice(0);
}

const observer: ChangeSetObserver = ({
  before,
  after,
  actorId,
  command,
  changeSet,
}) => {
  checked++;
  const problems = changeSetProblems(before, after, changeSet);
  if (!problems.length) return;
  const message = `Change-set oracle: ${command.type} by ${actorId} (${command.id})${isPersonalLedger(after) ? " on a personal ledger" : ""}\n${problems.join("\n")}`;
  failures.push(message);
  throw new Error(message);
};
observeChangeSets(observer);

// A failure a test caught and ignored still fails the process.
process.on("exit", () => {
  if (!failures.length) return;
  console.error(failures.join("\n\n"));
  process.exitCode = 1;
});
