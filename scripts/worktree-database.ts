import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { open, readFile, rename, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";
import {
  isWorktreeBranchName,
  neonApi,
  neonBranch,
  neonBranchSchema,
  neonDevelopment,
  neonEndpoint,
  neonEndpointId,
  setEnvValues,
  worktreeBranchName,
  type NeonBranch,
  type NeonDevelopment,
} from "../src/server/dev/development-database";

const ttlDays = 7;
const database = { name: "neondb", role: "neondb_owner" };
const branchesOf = (neon: NeonDevelopment) =>
  `/projects/${neon.projectId}/branches`;

const usage = `Usage: npm run db:worktree [-- --help]
       npm run db:worktree:delete

Gives this git worktree its own Neon database branch, so data written by
unmerged code never reaches other worktrees.

db:worktree         Create (or reuse) a "dev-<git branch>-<hash>" branch as a
                    child of dev-caishen, then point this worktree's .env.local
                    at it: DATABASE_URL (pooled), DATABASE_URL_UNPOOLED
                    (direct), and NEON_BRANCH. Other keys are left untouched.
                    The branch copies dev-caishen's current data and expires
                    ${ttlDays} days after the latest run; rerun to extend it,
                    or to recreate it after it expires. Run
                    \`npm run db:migrate\` afterwards if this worktree adds
                    migrations.
db:worktree:delete  Delete the branch named in .env.local's NEON_BRANCH,
                    or derive its name from Git if unset, then point
                    .env.local back at dev-caishen.

Requires the neon CLI, logged in with access to the project that .env.local
names in NEON_PROJECT_ID (see .env.example).
Only branches named "dev-..." whose parent is dev-caishen are ever created,
changed, or deleted; production and dev-caishen are refused.`;

async function main() {
  const [command, ...extra] = process.argv.slice(2);
  if (
    !command ||
    command === "--help" ||
    command === "-h" ||
    extra.includes("--help") ||
    extra.includes("-h")
  ) {
    console.log(usage);
    return;
  }
  if (extra.length || !["create", "delete"].includes(command))
    throw new Error(usage);

  const root = git("rev-parse", "--show-toplevel");
  const envPath = resolve(root, ".env.local");
  const env = await readFile(envPath, "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      throw new Error(
        `${envPath} is missing; copy .env.local from the main checkout first.`,
      );
    },
  );
  const file = parseEnv(env);
  const neon = neonDevelopment({ ...file, ...process.env });
  const branches = branchesOf(neon);
  const current = file.NEON_BRANCH === "" ? undefined : file.NEON_BRANCH;
  if (
    command === "delete" &&
    current &&
    (!isWorktreeBranchName(current) ||
      !/^dev-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(current))
  )
    throw new Error("Invalid NEON_BRANCH in .env.local; refusing to delete.");
  const parent = developmentParent(neon);

  if (command === "create") {
    const name = branchForCheckout(current);
    const branch = await ensureBranch(neon, name);
    await writeEnv(neon, envPath, env, branch);
    console.log(
      `${envPath} now uses Neon branch ${name} (${branch.id}), expiring ${branch.expires_at}.`,
    );
    return;
  }

  const name = current ?? branchForCheckout();
  const branch = findBranch(neon, name);
  if (branch) {
    neonApi(`${branches}/${branch.id}`, ["-X", "DELETE"]);
    console.log(`Deleted Neon branch ${name} (${branch.id}).`);
  } else console.log(`Neon branch ${name} does not exist.`);
  await writeEnv(neon, envPath, env, parent);
  console.log(`${envPath} now uses ${neon.developmentBranch.name}.`);
}

function branchForCheckout(current?: string) {
  const gitBranch = git("branch", "--show-current");
  const slug = worktreeBranchName(gitBranch);
  // Reuse a worktree's recorded name from before the hash was added.
  if (current === slug) return current;
  const hash = createHash("sha256")
    .update(gitBranch)
    .digest("hex")
    .slice(0, 12);
  const prefix = slug.slice(0, 64 - hash.length - 1).replace(/-$/, "");
  return `${prefix}-${hash}`;
}

function git(...args: string[]) {
  const output = execFileSync("git", args, { encoding: "utf8" }).trim();
  if (!output) throw new Error(`git ${args.join(" ")} returned nothing.`);
  return output;
}

function developmentParent(neon: NeonDevelopment) {
  const branch = neonBranch(neon.projectId, neon.developmentBranch.id);
  if (
    branch.name !== neon.developmentBranch.name ||
    branch.default ||
    branch.id === neon.productionBranchId
  )
    throw new Error(
      `Branch ${neon.developmentBranch.id} is not the non-default dev-caishen branch; refusing to continue.`,
    );
  return branch;
}

function assertWorktreeBranch(
  neon: NeonDevelopment,
  branch: NeonBranch,
  name: string,
) {
  if (
    branch.name !== name ||
    !isWorktreeBranchName(branch.name) ||
    branch.default ||
    branch.id === neon.productionBranchId ||
    branch.id === neon.developmentBranch.id ||
    branch.parent_id !== neon.developmentBranch.id ||
    branch.project_id !== neon.projectId
  )
    throw new Error(
      `Neon branch ${branch.name} (${branch.id}) is not a dev-caishen child branch; refusing to change it.`,
    );
}

function findBranch(neon: NeonDevelopment, name: string) {
  const { branches } = z
    .object({ branches: neonBranchSchema.array() })
    .parse(neonApi(branchesOf(neon), ["-Q", `search=${name}`]));
  const matches = branches.filter((branch) => branch.name === name);
  if (matches.length > 1)
    throw new Error(
      `Several Neon branches are named ${name}; resolve by hand.`,
    );
  if (matches[0]) assertWorktreeBranch(neon, matches[0], name);
  return matches[0];
}

async function ensureBranch(neon: NeonDevelopment, name: string) {
  const branches = branchesOf(neon);
  const expiresAt = new Date(
    Date.now() + ttlDays * 24 * 60 * 60 * 1000,
  ).toISOString();
  const existing = findBranch(neon, name);
  if (existing) {
    neonApi(`${branches}/${existing.id}`, [
      "-X",
      "PATCH",
      "-f",
      `branch.expires_at=${expiresAt}`,
    ]);
    console.log(`Reusing Neon branch ${name} (${existing.id}).`);
    return waitUntilReady(neon, existing);
  }
  const response = neonApi(branches, [
    "-X",
    "POST",
    "-d",
    JSON.stringify({
      branch: {
        name,
        parent_id: neon.developmentBranch.id,
        expires_at: expiresAt,
      },
      endpoints: [{ type: "read_write" }],
    }),
  ]);
  const { branch } = z.object({ branch: neonBranchSchema }).parse(response);
  assertWorktreeBranch(neon, branch, name);
  console.log(`Created Neon branch ${name} (${branch.id}).`);
  return waitUntilReady(neon, branch);
}

async function waitUntilReady(neon: NeonDevelopment, { id, name }: NeonBranch) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const branch = neonBranch(neon.projectId, id);
    assertWorktreeBranch(neon, branch, name);
    if (branch.current_state === "ready") return branch;
    await new Promise((done) => setTimeout(done, 2000));
  }
  throw new Error(`Neon branch ${id} did not become ready within 2 minutes.`);
}

function connectionUri(
  neon: NeonDevelopment,
  branchId: string,
  pooled: boolean,
) {
  const response = neonApi(`/projects/${neon.projectId}/connection_uri`, [
    "-Q",
    `branch_id=${branchId}`,
    "-Q",
    `database_name=${database.name}`,
    "-Q",
    `role_name=${database.role}`,
    "-Q",
    `pooled=${pooled}`,
  ]);
  return z.object({ uri: z.string() }).parse(response).uri;
}

async function writeEnv(
  neon: NeonDevelopment,
  path: string,
  original: string,
  branch: NeonBranch,
) {
  const pooled = connectionUri(neon, branch.id, true);
  const direct = connectionUri(neon, branch.id, false);
  const addresses = [pooled, direct].map(neonEndpointId);
  const { endpointId } = addresses[0]!;
  const endpoint = neonEndpoint(endpointId, neon.projectId);
  if (
    endpoint.branchId !== branch.id ||
    addresses.some(
      (url) =>
        url.endpointId !== endpointId || !endpoint.hosts.includes(url.hostname),
    )
  )
    throw new Error("Neon connection URLs do not match the requested branch.");
  const next = setEnvValues(original, {
    DATABASE_URL: pooled,
    DATABASE_URL_UNPOOLED: direct,
    NEON_BRANCH: branch.name,
  });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const { mode } = await stat(path);
  const file = await open(temporary, "wx", mode);
  try {
    try {
      await file.writeFile(next);
      await file.chmod(mode);
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

main().catch((failure: unknown) => {
  console.error(failure instanceof Error ? failure.message : failure);
  process.exitCode = 1;
});
