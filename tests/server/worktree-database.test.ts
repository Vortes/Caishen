import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";

void test("a missing direct URI stops teardown before deleting the branch or replacing the environment", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "caishen-branch-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    PATH: cwd + delimiter + process.env.PATH,
  };
  execFileSync("git", ["init", "--quiet", "--initial-branch=fixture"], {
    cwd,
    env,
  });
  const path = join(cwd, ".env.local");
  const original = "DATABASE_URL=pooled\nDATABASE_URL_UNPOOLED=direct\n";
  writeFileSync(path, original);
  // Neon returns only one of the connection strings needed to switch
  // back to the development branch.
  writeFileSync(
    join(cwd, "neon"),
    `#!/usr/bin/env node
    const path = process.argv[3];
    const branch = { id: "br-dev", name: "dev-caishen", project_id: "fixture", default: false };
    const child = { ...branch, id: "br-child", name: "dev-fixture", parent_id: branch.id };
    if (path.endsWith("/branches/br-dev")) console.log(JSON.stringify({ branch }));
    else if (path.endsWith("/branches")) console.log(JSON.stringify({ branches: [child] }));
    else if (path.endsWith("/branches/br-child")) console.log('{}');
    else if (path.endsWith("/connection_uri")) {
      console.log(process.argv.includes("pooled=true") ? '{"uri":"postgresql://localhost/pooled"}' : '{}');
    } else process.exit(1);
  `,
    { mode: 0o755 },
  );

  const result = spawnSync(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      resolve("scripts/worktree-database.ts"),
      "delete",
    ],
    {
      cwd,
      encoding: "utf8",
      env: {
        ...env,
        NEON_PROJECT_ID: "fixture",
        NEON_DEVELOPMENT_BRANCH_ID: "br-dev",
        NEON_DEVELOPMENT_ENDPOINT_ID: "ep-dev",
        NEON_PRODUCTION_BRANCH_ID: "br-prod",
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing.*connection URI/i);
  assert.doesNotMatch(result.stdout, /Deleted Neon branch/);
  assert.equal(readFileSync(path, "utf8"), original);
});
