import assert from "node:assert/strict";
import test from "node:test";
import { commandSchema } from "../../src/domain/engine";

void test("account dates outside the calendar are validation failures", () => {
  const account = {
    type: "account.add",
    id: "opening",
    accountId: "cash",
    name: "Cash",
    kind: "cash",
    openingBalance: 0,
  };
  assert.ok(
    commandSchema.safeParse({ ...account, date: "2024-02-29" }).success,
  );
  for (const date of ["2025-02-29", "2026-13-01", "2026-01-00"]) {
    assert.equal(commandSchema.safeParse({ ...account, date }).success, false);
  }
});
