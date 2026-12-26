import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

// Development data lives on the dev-caishen Neon branch and on per-worktree
// branches created from it (`npm run db:worktree`). Production is never a
// child of dev-caishen, so a verified parent rules it out.
export const developmentBranchName = "dev-caishen";
export const worktreeBranchPrefix = "dev-";

export type NeonDevelopment = {
  projectId: string;
  developmentBranch: { id: string; name: string; endpointId: string };
  productionBranchId: string;
};

export type EndpointBranch = {
  projectId: string;
  hosts: string[];
  branchId: string;
  branchName: string;
  parentId: string | null;
};
export type EndpointLookup = (
  endpointId: string,
  projectId: string,
) => EndpointBranch;

const endpointPattern = /^ep-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const branchPattern = /^br-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const projectPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Which Neon project holds development data is each developer's own, named
// in .env.local (see .env.example). The ids go into Neon API paths, so each
// must look like the id it claims to be.
export function neonDevelopment(
  env: Record<string, string | undefined>,
): NeonDevelopment {
  const read = (key: string, pattern: RegExp) => {
    const value = env[key];
    return value && pattern.test(value) ? value : undefined;
  };
  const projectId = read("NEON_PROJECT_ID", projectPattern);
  const branchId = read("NEON_DEVELOPMENT_BRANCH_ID", branchPattern);
  const endpointId = read("NEON_DEVELOPMENT_ENDPOINT_ID", endpointPattern);
  const productionBranchId = read("NEON_PRODUCTION_BRANCH_ID", branchPattern);
  if (!projectId || !branchId || !endpointId || !productionBranchId) {
    const missing = Object.entries({
      NEON_PROJECT_ID: projectId,
      NEON_DEVELOPMENT_BRANCH_ID: branchId,
      NEON_DEVELOPMENT_ENDPOINT_ID: endpointId,
      NEON_PRODUCTION_BRANCH_ID: productionBranchId,
    })
      .filter(([, value]) => !value)
      .map(([key]) => key);
    throw new Error(
      `A Neon development database needs ${missing.join(", ")} set to this project's ids; see .env.example.`,
    );
  }
  if (branchId === productionBranchId)
    throw new Error(
      "NEON_DEVELOPMENT_BRANCH_ID names the production branch; development data needs its own branch.",
    );
  return {
    projectId,
    developmentBranch: {
      id: branchId,
      name: developmentBranchName,
      endpointId,
    },
    productionBranchId,
  };
}

export function neonEndpointId(value: string) {
  const url = new URL(value);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !url.hostname.endsWith(".neon.tech")
  )
    throw new Error("Development data requires a Neon database URL.");
  const endpointId = url.hostname.split(".")[0]!.replace(/-pooler$/, "");
  if (!endpointPattern.test(endpointId))
    throw new Error("The database URL does not name a Neon endpoint.");
  return { endpointId, hostname: url.hostname };
}

export function isWorktreeBranchName(name: string | undefined) {
  return (
    !!name &&
    name.startsWith(worktreeBranchPrefix) &&
    name.length > worktreeBranchPrefix.length &&
    name !== developmentBranchName
  );
}

const localHosts = ["localhost", "127.0.0.1", "[::1]"];

// Accepts a Postgres on this machine, dev-caishen itself, or a branch named
// in NEON_BRANCH that Neon confirms is a direct child of dev-caishen and
// serves these exact hosts. Returns the branch name the URLs point at.
export function assertDevelopmentDatabase(
  env: Record<string, string | undefined>,
  lookup: EndpointLookup = neonEndpointBranch,
) {
  if (env.NODE_ENV === "production" || env.VERCEL_ENV === "production")
    throw new Error("Development data cannot be used in production.");
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
  const configured = [env.DATABASE_URL, env.DATABASE_URL_UNPOOLED].filter(
    (value): value is string => !!value,
  );
  if (configured.every((value) => localHosts.includes(new URL(value).hostname)))
    return "local";
  const urls = configured.map(neonEndpointId);
  const { endpointId } = urls[0]!;
  if (urls.some((url) => url.endpointId !== endpointId))
    throw new Error("Database URLs must point at the same Neon endpoint.");
  const neon = neonDevelopment(env);
  if (endpointId === neon.developmentBranch.endpointId)
    return neon.developmentBranch.name;

  const name = env.NEON_BRANCH;
  if (!isWorktreeBranchName(name))
    throw new Error(
      `Use dev-caishen or a worktree branch from \`npm run db:worktree\`; NEON_BRANCH must name a "${worktreeBranchPrefix}" branch.`,
    );
  const branch = lookup(endpointId, neon.projectId);
  if (
    branch.projectId !== neon.projectId ||
    branch.branchId === neon.productionBranchId ||
    branch.parentId !== neon.developmentBranch.id ||
    branch.branchName !== name ||
    urls.some((url) => !branch.hosts.includes(url.hostname))
  )
    throw new Error(
      `Endpoint ${endpointId} is not the dev-caishen child branch ${name}.`,
    );
  return name;
}

function neonError(path: string, error: unknown) {
  if (error instanceof SyntaxError)
    return new Error(`Neon CLI returned invalid JSON for ${path}.`);
  const detail =
    error instanceof Error && "stderr" in error
      ? String(error.stderr).trim()
      : error instanceof Error
        ? error.message
        : String(error);
  return new Error(
    `Neon CLI request ${path} failed (is \`neon\` installed and logged in?): ${detail}`,
  );
}

// Worktree setup can overlap independent reads. The endpoint guard below
// must still finish synchronously before a caller may use the database.
export async function neonGet(
  path: string,
  query: Record<string, string> = {},
): Promise<unknown> {
  const args = Object.entries(query).flatMap(([key, value]) => [
    "-Q",
    `${key}=${value}`,
  ]);
  try {
    const { stdout } = await promisify(execFile)("neon", [
      "api",
      path,
      ...args,
    ]);
    return JSON.parse(stdout);
  } catch (error) {
    throw neonError(path, error);
  }
}

export function neonApi(path: string, args: string[] = []): unknown {
  try {
    return JSON.parse(
      execFileSync("neon", ["api", path, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  } catch (error) {
    throw neonError(path, error);
  }
}

const branchId = z.string().regex(branchPattern);
export const neonBranchSchema = z.object({
  id: branchId,
  name: z.string().min(1),
  project_id: z.string().regex(projectPattern),
  parent_id: branchId.nullish(),
  default: z.boolean(),
  current_state: z.string(),
  expires_at: z.string().nullish(),
});
export type NeonBranch = z.infer<typeof neonBranchSchema>;

export function neonBranch(projectId: string, id: string) {
  const { branch } = z
    .object({ branch: neonBranchSchema })
    .parse(neonApi(`/projects/${projectId}/branches/${id}`));
  if (branch.id !== id || branch.project_id !== projectId)
    throw new Error(
      "Neon branch did not match the requested branch and project.",
    );
  return branch;
}

export function neonEndpoint(endpointId: string, projectId: string) {
  const { endpoint } = z
    .object({
      endpoint: z.object({
        id: z.literal(endpointId),
        project_id: z.literal(projectId),
        branch_id: branchId,
        host: z.string().min(1),
        hosts: z
          .object({
            read_write_host: z.string().nullish(),
            read_write_pooled_host: z.string().nullish(),
          })
          .nullish(),
      }),
    })
    .parse(neonApi(`/projects/${projectId}/endpoints/${endpointId}`));
  return {
    projectId: endpoint.project_id,
    branchId: endpoint.branch_id,
    hosts: [
      endpoint.host,
      endpoint.host.replace(`${endpointId}.`, `${endpointId}-pooler.`),
      endpoint.hosts?.read_write_host,
      endpoint.hosts?.read_write_pooled_host,
    ].filter((host): host is string => !!host),
  };
}

const verified = new Map<string, EndpointBranch>();

export function neonEndpointBranch(
  endpointId: string,
  projectId: string,
): EndpointBranch {
  const key = `${projectId}/${endpointId}`;
  const known = verified.get(key);
  if (known) return known;
  const endpoint = neonEndpoint(endpointId, projectId);
  const branch = neonBranch(projectId, endpoint.branchId);
  const result = {
    ...endpoint,
    branchName: branch.name,
    parentId: branch.parent_id ?? null,
  };
  verified.set(key, result);
  return result;
}

// "feature/Plan Storage" becomes "dev-feature-plan-storage".
export function worktreeBranchName(gitBranch: string) {
  const slug = gitBranch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  const name = `${worktreeBranchPrefix}${slug}`;
  if (!isWorktreeBranchName(name))
    throw new Error(
      `Git branch "${gitBranch}" cannot name a worktree database branch; rename it.`,
    );
  return name;
}

// Replaces each key's assignments in a dotenv file, keeping every other
// line, comment, and blank as written; missing keys are appended.
export function setEnvValues(text: string, values: Record<string, string>) {
  const pending = new Map(Object.entries(values));
  const lines = text.split("\n").flatMap((line) => {
    const key = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(
      line,
    )?.[1];
    if (!key || !Object.hasOwn(values, key)) return [line];
    if (!pending.has(key)) return [];
    pending.delete(key);
    return [`${key}=${JSON.stringify(values[key])}`];
  });
  if (pending.size) {
    if (lines.at(-1) === "") lines.pop();
    for (const [key, value] of pending)
      lines.push(`${key}=${JSON.stringify(value)}`);
    lines.push("");
  }
  return lines.join("\n");
}
