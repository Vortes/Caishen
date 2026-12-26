import { availableParallelism } from "node:os";
import { run, withTestPostgres } from "../src/server/dev/test-postgres";

const usage = `Usage: npm run test:db [-- <node --test arguments>]

Runs the database tests against a Postgres started for this run and removed
afterwards. Nothing is read from .env.local and no other database is touched.

The run starts a Postgres of the version production runs, applies every
migration to one template database, then runs the test files in parallel.
Each test file gets a database of its own, copied from the template
(tests/database/setup.ts), so files never see each other's rows.

Arguments after -- go to \`node --test\`. Name test files to run only those:

  npm run test:db -- tests/database/budget.test.ts
  npm run test:db -- --test-name-pattern="settling up"`;

const allTests = "tests/database/*.test.ts";

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    return;
  }
  const namesTests = args.some((arg) => arg.endsWith(".test.ts"));
  process.exitCode = await withTestPostgres((templateUrl) =>
    run(
      process.execPath,
      [
        "--import",
        "tsx",
        "--import",
        "./tests/change-set-oracle.ts",
        "--import",
        "./tests/database/setup.ts",
        "--test",
        // Leave capacity for Postgres while each file copies its database
        // and starts its own Prisma pool. Allow explicit CLI overrides.
        ...(!args.some((arg) => arg.startsWith("--test-concurrency"))
          ? [
              `--test-concurrency=${Math.min(4, Math.max(1, availableParallelism() - 1))}`,
            ]
          : []),
        ...args,
        ...(namesTests ? [] : [allTests]),
      ],
      {
        TEST_DATABASE_TEMPLATE_URL: templateUrl,
        // The tests supply the settings they exercise; the app's own
        // required settings are not part of a database test.
        SKIP_ENV_VALIDATION: "1",
      },
    ),
  );
}

main().catch((failure: unknown) => {
  console.error(failure instanceof Error ? failure.message : failure);
  process.exitCode = 1;
});
