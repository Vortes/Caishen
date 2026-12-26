import { run, withTestPostgres } from "../src/server/dev/test-postgres";

const usage = `Usage: npm run test:e2e [-- <playwright test arguments>]

Runs the E2E tests against a Postgres started for this run and removed
afterwards. The app server Playwright starts, and the specs themselves, use
that database in place of the one .env.local names. Clerk's development
keys still come from .env.local, because the specs sign in for real.

Arguments after -- go to \`playwright test\`:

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
  process.exitCode = await withTestPostgres((databaseUrl) =>
    run("npx", ["playwright", "test", ...args], {
      CAISHEN_E2E_TEMPORARY_POSTGRES: new URL(databaseUrl).host,
      DATABASE_URL: databaseUrl,
      DATABASE_URL_UNPOOLED: databaseUrl,
    }),
  );
}

main().catch((failure: unknown) => {
  console.error(failure instanceof Error ? failure.message : failure);
  process.exitCode = 1;
});
