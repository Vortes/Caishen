import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { parseEnv } from "node:util";
import {
  assertDevelopmentDatabase,
  neonDevelopment,
  setEnvValues,
  worktreeBranchName,
  type EndpointBranch,
} from "../../src/server/dev/development-database";

import {
  neon,
  developmentHost,
  host,
  pooledHost,
  child as worktreeChild,
} from "./neon-fixture";
const worktree = {
  ...neon,
  DATABASE_URL: `postgresql://user:pass@${pooledHost}/neondb`,
  DATABASE_URL_UNPOOLED: `postgresql://user:pass@${host}/neondb`,
  NEON_BRANCH: "dev-plan-storage",
};
const child = { ...worktreeChild, branchName: worktree.NEON_BRANCH };
const branch = {
  id: child.branchId,
  project_id: child.projectId,
  parent_id: child.parentId,
  name: child.branchName,
  default: false,
  current_state: "ready",
};
const project = `/projects/${neon.NEON_PROJECT_ID}`;
const endpoint = {
  id: "ep-quiet-lake-a1b2c3d4",
  project_id: child.projectId,
  branch_id: child.branchId,
  host,
};
const parent = {
  ...branch,
  id: neon.NEON_DEVELOPMENT_BRANCH_ID,
  parent_id: undefined,
  name: "dev-caishen",
};

function fakeNeon(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "caishen-neon-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reply = (responses: Record<string, unknown>) =>
    writeFileSync(
      join(root, "neon"),
      `#!${process.execPath}
const pooled = process.argv.find(arg => arg.startsWith("pooled="));
const response = ${JSON.stringify(responses)}[process.argv[3] + (pooled ? "?" + pooled : "")];
if (!response) process.exit(1);
console.log(JSON.stringify(response));
`,
      { mode: 0o700 },
    );
  return { root, reply };
}

const original = `NEON_BRANCH=${child.branchName}\n`;
function worktreeCli(t: TestContext) {
  const { root, reply } = fakeNeon(t);
  const env = join(root, ".env.local");
  writeFileSync(env, original);
  writeFileSync(
    join(root, "git"),
    `#!${process.execPath}
console.log(process.argv[2] === "branch" ? "plan-storage" : process.env.PATH);
`,
    { mode: 0o700 },
  );
  return (
    command: "create" | "delete",
    overrides: Record<string, unknown> = {},
  ) => {
    reply({
      [`${project}/branches/${parent.id}`]: { branch: parent },
      [`${project}/branches`]: { branches: [branch] },
      [`${project}/branches/${branch.id}`]: { branch },
      [`${project}/connection_uri?pooled=true`]: { uri: worktree.DATABASE_URL },
      [`${project}/connection_uri?pooled=false`]: {
        uri: worktree.DATABASE_URL_UNPOOLED,
      },
      [`${project}/endpoints/${endpoint.id}`]: { endpoint },
      ...overrides,
    });
    const { status, stderr, stdout } = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/worktree-database.ts", command],
      {
        encoding: "utf8",
        env: { ...neon, NODE_ENV: "test", PATH: root },
      },
    );
    return { status, stderr, stdout, env: readFileSync(env, "utf8") };
  };
}

const lookupOf =
  (branch: EndpointBranch) => (endpointId: string, projectId: string) => {
    assert.equal(endpointId, "ep-quiet-lake-a1b2c3d4");
    assert.equal(projectId, neon.NEON_PROJECT_ID);
    return branch;
  };
const unreachable = () => {
  throw new Error("Neon must not be consulted.");
};

void test("dev-caishen is accepted by endpoint without consulting Neon", () => {
  assert.equal(
    assertDevelopmentDatabase(
      {
        ...neon,
        DATABASE_URL: `postgresql://user:pass@${developmentHost.replace(".c-6", "-pooler.c-6")}/neondb`,
      },
      unreachable,
    ),
    "dev-caishen",
  );
});

void test("the Neon project is the one the environment names, and every id must be present and well formed", () => {
  assert.deepEqual(neonDevelopment(neon), {
    projectId: "calm-meadow-12345678",
    developmentBranch: {
      id: "br-still-pond-a1b2c3d4",
      name: "dev-caishen",
      endpointId: "ep-still-pond-a1b2c3d4",
    },
    productionBranchId: "br-tall-pine-a1b2c3d4",
  });
  for (const key of Object.keys(neon))
    for (const value of [undefined, "", "../branches", "BR-UPPER"])
      assert.throws(
        () => neonDevelopment({ ...neon, [key]: value }),
        (error: Error) =>
          error.message.includes(key) && error.message.includes(".env.example"),
      );
  assert.throws(
    () =>
      neonDevelopment({
        ...neon,
        NEON_DEVELOPMENT_BRANCH_ID: neon.NEON_PRODUCTION_BRANCH_ID,
      }),
    /production branch/,
  );
});

void test("a Neon database is refused until its project is named, and a local one never needs it", () => {
  assert.throws(
    () =>
      assertDevelopmentDatabase(
        { ...worktree, NEON_PROJECT_ID: undefined },
        unreachable,
      ),
    /NEON_PROJECT_ID/,
  );
  assert.equal(
    assertDevelopmentDatabase(
      { DATABASE_URL: "postgresql://user:pass@localhost/caishen" },
      unreachable,
    ),
    "local",
  );
});

void test("a worktree branch is accepted only when Neon confirms it is a named child of dev-caishen", () => {
  assert.equal(
    assertDevelopmentDatabase(worktree, lookupOf(child)),
    "dev-plan-storage",
  );
  for (const branch of [
    { ...child, parentId: neon.NEON_PRODUCTION_BRANCH_ID },
    { ...child, parentId: null },
    { ...child, parentId: "br-other-a1b2c3d4" },
    { ...child, branchId: neon.NEON_PRODUCTION_BRANCH_ID },
    { ...child, branchName: "dev-renamed" },
    { ...child, projectId: "other-project-123" },
    { ...child, hosts: [host] },
  ])
    assert.throws(
      () => assertDevelopmentDatabase(worktree, lookupOf(branch)),
      /is not the dev-caishen child branch dev-plan-storage/,
    );
});

void test("a mismatched Neon branch cannot authorize a worktree or poison the next lookup", (t) => {
  const { root, reply } = fakeNeon(t);
  const path = process.env.PATH;
  t.after(() => {
    process.env.PATH = path;
  });
  process.env.PATH = root;
  const respond = (record: typeof branch) =>
    reply({
      [`${project}/endpoints/${endpoint.id}`]: { endpoint },
      [`${project}/branches/${child.branchId}`]: { branch: record },
    });
  respond({ ...branch, id: "br-other" });
  assert.throws(() => assertDevelopmentDatabase(worktree), /Neon branch/);
  respond({ ...branch, project_id: "another-project" });
  assert.throws(() => assertDevelopmentDatabase(worktree), /Neon branch/);
  respond(branch);
  assert.equal(assertDevelopmentDatabase(worktree), worktree.NEON_BRANCH);
});

void test("worktree deletion requires Neon to confirm that the branch is not the default", (t) => {
  const run = worktreeCli(t);
  const result = run("delete", {
    [`${project}/branches`]: { branches: [{ ...branch, default: undefined }] },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /default/);
  assert.equal(result.env, original);
});

void test("a missing direct URI stops teardown before deleting the branch or replacing the environment", (t) => {
  const run = worktreeCli(t);
  const result = run("delete", {
    [`${project}/connection_uri?pooled=false`]: {},
  });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /Deleted Neon branch/);
  assert.match(result.stderr, /missing direct connection URI/i);
  assert.equal(result.env, original);
});

void test("worktree setup refuses a different branch returned by the readiness check", (t) => {
  const run = worktreeCli(t);
  const result = run("create", {
    [`${project}/branches/${branch.id}`]: { branch: parent },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Neon branch/);
  assert.equal(result.env, original);
});

void test("worktree setup writes only the verified branch's pooled and direct URLs", (t) => {
  const run = worktreeCli(t);
  const failure = run("create", {
    [`${project}/endpoints/${endpoint.id}`]: {
      endpoint: { ...endpoint, branch_id: parent.id },
    },
  });
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /branch/);
  assert.equal(failure.env, original);

  const success = run("create");
  assert.equal(success.status, 0, success.stderr);
  assert.deepEqual({ ...neon, ...parseEnv(success.env) }, worktree);
});

void test("production, lookalikes, and unnamed branches are refused before any lookup", () => {
  let lookups = 0;
  for (const patch of [
    { NEON_BRANCH: undefined },
    { NEON_BRANCH: "production" },
    { NEON_BRANCH: "dev-caishen" },
    { NEON_BRANCH: "dev-" },
    { NEON_BRANCH: "review-plan-storage" },
    { NODE_ENV: "production" },
    { VERCEL_ENV: "production" },
    { DATABASE_URL: undefined },
    { DATABASE_URL: "postgresql://user:pass@localhost/neondb" },
    { DATABASE_URL: `postgresql://user:pass@${host}.example.com/neondb` },
    { DATABASE_URL: `mysql://user:pass@${host}/neondb` },
    {
      DATABASE_URL_UNPOOLED: `postgresql://user:pass@${developmentHost}/neondb`,
    },
  ])
    assert.throws(() =>
      assertDevelopmentDatabase({ ...worktree, ...patch }, () => {
        lookups++;
        return child;
      }),
    );
  assert.equal(lookups, 0);
});

void test("worktree branch names are slugs of the git branch and never dev-caishen", () => {
  assert.equal(worktreeBranchName("worktree-db"), "dev-worktree-db");
  assert.equal(
    worktreeBranchName("Feature/Plan Storage__v2"),
    "dev-feature-plan-storage-v2",
  );
  assert.equal(worktreeBranchName("x".repeat(80)).length, 64);
  for (const name of ["caishen", "Caishen", "///", ""])
    assert.throws(() => worktreeBranchName(name));
});

void test("env updates replace only the named keys and keep everything else", () => {
  const original = [
    'DATABASE_URL="old-pooled"',
    "DATABASE_URL_UNPOOLED=old-direct",
    'NEON_BRANCH="dev-caishen"',
    "",
    "# Clerk",
    "CLERK_SECRET_KEY=sk_test_x # keep",
    "DATABASE_URL=duplicate",
    "",
  ].join("\n");
  assert.equal(
    setEnvValues(original, {
      DATABASE_URL: "postgresql://a",
      DATABASE_URL_UNPOOLED: "postgresql://b",
      NEON_BRANCH: "dev-worktree-db",
    }),
    [
      'DATABASE_URL="postgresql://a"',
      'DATABASE_URL_UNPOOLED="postgresql://b"',
      'NEON_BRANCH="dev-worktree-db"',
      "",
      "# Clerk",
      "CLERK_SECRET_KEY=sk_test_x # keep",
      "",
    ].join("\n"),
  );
  assert.equal(
    setEnvValues("CLERK_SECRET_KEY=x", { NEON_BRANCH: "dev-a" }),
    'CLERK_SECRET_KEY=x\nNEON_BRANCH="dev-a"\n',
  );
});
