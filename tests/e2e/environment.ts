import {
  assertDevelopmentDatabase,
  type EndpointLookup,
} from "../../src/server/dev/development-database";

export const shellPath = "/app";
// Where the shell test server leaves the emails it would have sent.
export const outboxPath = ".next/cache/playwright/outbox";
// The specs run against a production build, the app as Vercel serves it.
// A development server compiles each page the first time a spec opens it,
// and specs spent much of their time waiting on that. tsconfig.json includes
// this folder's types, so a build doesn't rewrite it.
export const buildDir = ".next/cache/e2e-build";

export function serverCommand({
  hostname,
  port,
}: {
  hostname: string;
  port: string;
}) {
  const start = `npm run start -- --hostname ${hostname} --port ${port}`;
  // Only the CI shards receive a build from this run. Local runs always
  // build the current worktree, even if an older build is still on disk.
  return process.env.CAISHEN_E2E_PREBUILT === "1"
    ? start
    : `npm run build -- --no-lint && ${start}`;
}

export function assertE2EClerk(env: Record<string, string | undefined>) {
  if (env.NODE_ENV === "production" || env.VERCEL_ENV === "production")
    throw new Error("E2E identities cannot be used in production.");
  if (
    !env.CLERK_SECRET_KEY?.startsWith("sk_test_") ||
    !env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_")
  )
    throw new Error("E2E tests require Clerk development keys.");
}

// The specs create and delete financial data, so the database must be one
// made for that: the Postgres `npm run test:e2e` starts for the run, or, when
// Playwright is run on its own, dev-caishen or a verified worktree branch
// under it. The managed web server inherits these same URLs; an unrelated
// running app must never be reused.
export function e2eEnvironment(
  env: Record<string, string | undefined>,
  lookup?: EndpointLookup,
) {
  for (const key of ["DATABASE_URL", "DATABASE_URL_UNPOOLED"] as const)
    if (!env[key]) throw new Error(`${key} is required for isolated E2E data.`);
  assertDevelopmentDatabase(env, lookup);
  if (
    new URL(env.DATABASE_URL!).pathname !==
    new URL(env.DATABASE_URL_UNPOOLED!).pathname
  )
    throw new Error("E2E database URLs must name the same database.");
  assertE2EClerk(env);

  const baseURL = env.PLAYWRIGHT_BASE_URL ?? "http://localhost:3100";
  const url = new URL(baseURL);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "localhost" ||
    !url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw new Error(
      "E2E requires a managed localhost origin with an explicit port.",
    );
  return { baseURL: url.origin, port: url.port, hostname: url.hostname };
}
