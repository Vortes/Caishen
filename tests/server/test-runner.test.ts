import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";

// A file cannot hold a temporary database. Even on a machine where Postgres
// can't start, the runner should report missing credentials first.
function runWithoutDatabase(script: string, env: Record<string, string>) {
  const file = resolve("package.json");
  return spawnSync(process.execPath, ["--import", "tsx", script], {
    encoding: "utf8",
    env: {
      ...process.env,
      TMPDIR: file,
      TEMP: file,
      TMP: file,
      TSX_DISABLE_CACHE: "1",
      ...env,
    },
  });
}

void test("the Sandbox runner names only the missing credentials before setup", () => {
  const result = runWithoutDatabase("scripts/test-sandbox.ts", {
    PLAID_SANDBOX_CLIENT_ID: "fixture",
    PLAID_SANDBOX_SECRET: "",
  });
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /Configure repository secrets: PLAID_SANDBOX_SECRET/,
  );
});

void test("the browser test runner refuses non-test Clerk keys before setup", () => {
  const result = runWithoutDatabase("scripts/test-e2e.ts", {
    CLERK_SECRET_KEY: "sk_live_fixture",
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_fixture",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /E2E tests require Clerk development keys/);
});
