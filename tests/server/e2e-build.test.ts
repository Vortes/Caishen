import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";

// A tiny project with a real build command and a public asset.
function project(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "caishen-build-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const dist = ".next/cache/e2e-build";
  const write = (name: string, text: string) =>
    writeFileSync(join(cwd, name), text);
  mkdirSync(join(cwd, "node_modules"));
  write("node_modules/.package-lock.json", "{}");
  write(
    "package.json",
    JSON.stringify({ scripts: { build: "node build.mjs" } }),
  );
  write(
    "build.mjs",
    `
    import { mkdirSync, copyFileSync, writeFileSync } from "node:fs";
    const root = process.env.NEXT_DIST_DIR;
    mkdirSync(root, { recursive: true });
    copyFileSync("style.css", root + "/style.css");
    writeFileSync(root + "/BUILD_ID", "fixture");
    console.log("Compiled CSS");
  `,
  );
  write("style.css", "body { color: red }");
  const build = (env = {}) =>
    spawnSync(process.execPath, [resolve("scripts/build-e2e.ts")], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, CI: "", NEXT_DIST_DIR: dist, ...env },
    });
  return { build, write, dist };
}

void test("Playwright reuses a complete local build until its inputs change", (t) => {
  const { build, write, dist } = project(t);
  const first = build();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Compiled CSS/);
  assert.match(build().stdout, /Reusing/);
  write("style.css", "body { color: tan }");
  assert.match(build().stdout, /Compiled CSS/);
  write(dist + "/style.css", "broken");
  assert.match(build().stdout, /Compiled CSS/);
  assert.match(build({ NEXT_PUBLIC_TEST: "new" }).stdout, /Compiled CSS/);
});
