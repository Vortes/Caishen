import { spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";

const domain = ["tests/domain/*.test.ts"];
const services = ["tests/integrations/*.test.ts", "tests/server/*.test.ts"];
const suites = { domain, services, all: [...domain, ...services] };

const [suite, ...args] = process.argv.slice(2);
if (suite !== "all" && suite !== "domain" && suite !== "services")
  throw new Error("Expected all, domain or services");

// A separate process loads TypeScript and the change-set oracle for each
// file. Keep Node's lower default on small runners and allow CLI overrides.
const workers = Math.min(3, Math.max(1, availableParallelism() - 1));
const result = spawnSync(
  process.execPath,
  [
    "--import",
    "tsx",
    "--import",
    "./tests/change-set-oracle.ts",
    "--test",
    `--test-concurrency=${workers}`,
    ...args,
    ...(args.some((arg) => arg.endsWith(".test.ts")) ? [] : suites[suite]),
  ],
  { stdio: "inherit" },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
