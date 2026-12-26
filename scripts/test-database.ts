import { runNodeTests } from "./run-node-tests";

const usage = `Usage: npm run test:db [-- <node --test arguments>]

Runs the database tests against a Postgres started for this run and removed
afterwards. Nothing is read from .env.local and no other database is touched.

The run starts a Postgres of the version production runs, applies every
migration to one template database, then runs the test files in parallel.
Each test file gets a database of its own, copied from the template
(tests/database/setup.ts), so files never see each other's rows.

Arguments after -- go to \`node --test\`. Name test files to run only those:

  npm run test:db -- tests/database/budget.test.ts
  npm run test:db -- --test-name-pattern="rejecting a settlement"`;

const allTests = "tests/database/*.test.ts";

await runNodeTests(usage, (args, templateUrl) => {
  const namesTests = args.some((arg) => arg.endsWith(".test.ts"));
  return {
    args: [
      "--import",
      "./tests/database/setup.ts",
      "--test",
      ...args,
      ...(namesTests ? [] : [allTests]),
    ],
    env: { TEST_DATABASE_TEMPLATE_URL: templateUrl },
  };
});
