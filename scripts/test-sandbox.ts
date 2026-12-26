import { runNodeTests } from "./run-node-tests";

const usage = `Usage: npm run test:sandbox [-- <node --test arguments>]

Runs the Plaid Sandbox smoke test: real Sandbox API calls, with the budget
it sets up kept in a Postgres started for this run and removed afterwards.
No other database is touched.

It needs PLAID_SANDBOX_CLIENT_ID and PLAID_SANDBOX_SECRET, from the
environment or from .env.local.`;

await runNodeTests(
  usage,
  (args, databaseUrl) => ({
    args: ["--test", ...args, "tests/sandbox/*.test.ts"],
    env: { DATABASE_URL: databaseUrl, DATABASE_URL_UNPOOLED: databaseUrl },
  }),
  ["PLAID_SANDBOX_CLIENT_ID", "PLAID_SANDBOX_SECRET"],
);
