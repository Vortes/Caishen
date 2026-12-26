const usage = `Usage: npm run test:sandbox [-- <node --test arguments>]

Runs the Plaid Sandbox smoke test: real Sandbox API calls, with the budget
it sets up kept in a Postgres started for this run and removed afterwards.
No other database is touched.

It needs PLAID_SANDBOX_CLIENT_ID and PLAID_SANDBOX_SECRET, from the
environment or from .env.local.`;

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    return;
  }
  const missing = ["PLAID_SANDBOX_CLIENT_ID", "PLAID_SANDBOX_SECRET"].filter(
    (name) => !process.env[name],
  );
  if (missing.length)
    throw new Error(`Configure repository secrets: ${missing.join(", ")}`);

  const { run, withTestPostgres } =
    await import("../src/server/dev/test-postgres");
  process.exitCode = await withTestPostgres((databaseUrl) =>
    run(
      process.execPath,
      ["--import", "tsx", "--test", ...args, "tests/sandbox/*.test.ts"],
      {
        DATABASE_URL: databaseUrl,
        DATABASE_URL_UNPOOLED: databaseUrl,
        // The test supplies the settings it exercises; the app's own
        // required settings are not part of it.
        SKIP_ENV_VALIDATION: "1",
      },
    ),
  );
}

main().catch((failure: unknown) => {
  console.error(failure instanceof Error ? failure.message : failure);
  process.exitCode = 1;
});
