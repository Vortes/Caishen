import nextEnv from "@next/env";
import { fileURLToPath } from "node:url";
import { assertE2EClerk } from "../tests/e2e/environment";

const usage = `Usage: npm run test:e2e [-- <playwright test arguments>]

Runs the E2E tests against a Postgres started for this run and removed
afterwards. The app server Playwright starts, and the specs themselves, use
that database in place of the one .env.local names. Clerk's development
keys still come from .env.local, because the specs sign in for real.

Arguments after -- go to \`playwright test\`:

  npm run test:e2e -- --list           # discovery only, no database needed
  npm run test:e2e -- shell-assignment
  npm run test:e2e -- --config playwright.bank-link.config.ts

Running \`npx playwright test\` on its own skips all this and uses the
development database .env.local names.`;

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    return;
  }
  // Use Playwright's environment precedence for the preflight, but leave
  // its .env.local values out of the Postgres and migration processes.
  nextEnv.loadEnvConfig(process.cwd(), true);
  assertE2EClerk(process.env);
  nextEnv.resetEnv();

  const { run, withTestPostgres } =
    await import("../src/server/dev/test-postgres");
  const playwright = fileURLToPath(import.meta.resolve("@playwright/test/cli"));
  const runPlaywright = (databaseUrl: string) =>
    run(process.execPath, [playwright, "test", ...args], {
      CAISHEN_E2E_TEMPORARY_POSTGRES: new URL(databaseUrl).host,
      DATABASE_URL: databaseUrl,
      DATABASE_URL_UNPOOLED: databaseUrl,
    });

  // Only a leading --list is unambiguously a flag, never a filter value.
  // Keep both URLs local and unusable even if .env.local names a real DB.
  process.exitCode =
    args[0] === "--list"
      ? await runPlaywright("postgresql://127.0.0.1:1/discovery")
      : await withTestPostgres(runPlaywright);
}

main().catch((failure: unknown) => {
  console.error(failure instanceof Error ? failure.message : failure);
  process.exitCode = 1;
});
