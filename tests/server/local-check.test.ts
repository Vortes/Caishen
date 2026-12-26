import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";

// Use a small syntax check so the unit suite doesn't recursively lint and
// type check the entire repository. Only the CLI result is observed.
function project(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "caishen-check-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (name: string, text: string) =>
    writeFileSync(join(cwd, name), text);
  write(
    "package.json",
    JSON.stringify({ scripts: { "check:full": "node --check example.js" } }),
  );
  mkdirSync(join(cwd, "node_modules"));
  write("node_modules/.package-lock.json", "{}");
  write("example.js", "const a = 1");
  const check = () =>
    spawnSync(process.execPath, [resolve("scripts/check.ts")], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, CI: "" },
    });
  return { check, write };
}

void test("an unchanged check is reused, but edits and failing checks always take effect", (t) => {
  const { check, write } = project(t);
  const first = check();
  assert.equal(first.status, 0, first.stderr);
  assert.match(check().stdout, /unchanged/);

  write("example.js", "const a = ;");
  assert.equal(check().status, 1);
  assert.equal(check().status, 1);
});

void test("an unavailable cache does not turn a passing check into a failure", (t) => {
  const { check, write } = project(t);
  write("node_modules/.cache", "not a directory");
  const result = check();
  assert.equal(result.status, 0, result.stderr);
});
