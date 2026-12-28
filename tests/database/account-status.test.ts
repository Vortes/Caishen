import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { Command } from "../../src/domain/engine";
import type { WireRow } from "../../src/domain/rows";
import { assertDevelopmentDatabase } from "../../src/server/dev/development-database";
import { apiFixture, databaseClientBuild } from "./fixtures";

// An account's status saved through budget.execute, read back in the
// budget view and the way a browser reads it, through sync.pull.
assertDevelopmentDatabase(process.env);
const month = "2026-10";
type WithoutId<T> = T extends { id: string } ? Omit<T, "id"> : never;

async function savings(t: TestContext) {
  const { people } = await apiFixture(t, ["Alan"]);
  const alan = people[0]!;
  const run = (command: WithoutId<Command>) =>
    alan.run({ ...command, id: randomUUID() });
  for (const [accountId, name, openingBalance] of [
    ["checking", "Checking", 100_000],
    ["savings", "Savings", 50_000],
  ] as const)
    await run({
      type: "account.add",
      accountId,
      name,
      kind: "cash",
      openingBalance,
      date: `${month}-01`,
    });
  // Savings' status as a browser pulling changes since the revision holds
  // it: undefined for an active account, null when the pull leaves it out.
  const pulledStatus = async (since: number | null) => {
    const rows: WireRow[] = [];
    let cursor: string | undefined;
    do {
      const page = await alan.api.sync.pull({
        since,
        cursor,
        clientBuild: databaseClientBuild,
      });
      rows.push(...page.rows);
      cursor = page.nextCursor;
    } while (cursor);
    const row = rows.find(
      (item) =>
        item.table === "account" && item.id === `${alan.userId}/savings`,
    );
    return row?.table === "account" && row.data ? row.data.inactive : null;
  };
  return { alan, run, pulledStatus };
}

void test("archiving, excluding and restoring an account are saved and reach the browser", async (t) => {
  const { alan, run, pulledStatus } = await savings(t);
  const before = (await alan.state()).revision;

  await run({
    type: "account.status",
    accountId: "savings",
    status: "archived",
    date: `${month}-07`,
    adjustmentId: "closing",
    adjustment: -50_000,
  });

  let view = (await alan.state()).view!;
  const account = () => view.accounts.find((item) => item.id === "savings")!;
  assert.equal(account().inactive, "archived");
  assert.equal(account().balance, 0);
  assert.equal(view.cash, 100_000);
  assert.ok(view.budget.transactions.some((item) => item.id === "closing"));
  assert.equal(await pulledStatus(before), "archived");
  assert.equal(await pulledStatus(null), "archived");

  await assert.rejects(
    run({
      type: "transaction.upsert",
      transactionId: "late",
      accountId: "savings",
      date: `${month}-08`,
      amount: -1_000,
      payee: "Late fee",
      status: "posted",
    }),
    /Savings is archived, so its activity can't change. Restore it first/,
  );

  await run({
    type: "account.status",
    accountId: "savings",
    status: "active",
    date: `${month}-08`,
  });
  const restored = (await alan.state()).revision;
  view = (await alan.state()).view!;
  assert.equal(account().inactive, undefined);
  assert.equal(await pulledStatus(null), undefined);

  await run({
    type: "account.status",
    accountId: "savings",
    status: "excluded",
    date: `${month}-08`,
  });
  view = (await alan.state()).view!;
  assert.equal(account().inactive, "excluded");
  assert.equal(view.cash, 100_000);
  assert.equal(await pulledStatus(restored), "excluded");
});
