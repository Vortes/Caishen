import { availableParallelism } from "node:os";
import { runNodeTests } from "./run-node-tests";

const usage = `Usage: npm run test:db [-- <node --test arguments>]

Runs the database tests against a Postgres started for this run and removed
afterwards. Nothing is read from .env.local and no other database is touched.

The run starts a Postgres of the version production runs, applies every
migration to one template database, then runs the test files in parallel.
Each test file gets a database of its own, copied from the template
(tests/database/setup.ts), so files never see each other's rows.

At most three files run at once by default. Arguments after -- go to
\`node --test\`. Override the limit or name test files to run only those:

  npm run test:db -- --test-concurrency=2
  npm run test:db -- tests/database/budget.test.ts
  npm run test:db -- --test-name-pattern="rejecting a settlement"`;

const allTests = "tests/database/*.test.ts";

await runNodeTests(usage, (args, templateUrl) => {
  const namesTests = args.some((arg) => arg.endsWith(".test.ts"));
  // Each file starts a process with its own Prisma client and database.
  // Keep Node's lower default on small runners. A later CLI flag wins.
  const workers = Math.min(3, Math.max(1, availableParallelism() - 1));
  return {
    args: [
      "--import",
      "./tests/database/setup.ts",
      "--test",
      `--test-concurrency=${workers}`,
      ...args,
      ...(namesTests ? [] : [allTests]),
    ],
    env: { TEST_DATABASE_TEMPLATE_URL: templateUrl },
  };
});
