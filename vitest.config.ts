import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "~": fileURLToPath(new URL("./src", import.meta.url)) } },
  oxc: {
    jsx: { runtime: "automatic" },
    typescript: { onlyRemoveTypeImports: false },
  },
  test: {
    environment: "jsdom",
    include: ["tests/components/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/components/setup.ts"],
    // Each worker loads jsdom and a full app shell. More simultaneous
    // renders can push even unrelated interactions past their deadlines.
    maxWorkers: Math.min(6, Math.max(1, availableParallelism() - 1)),
    // Whole-shell renders take seconds; a busy machine (parallel suites,
    // other worktrees) can more than double that.
    testTimeout: 20_000,
    environmentOptions: {
      jsdom: { url: "http://localhost/app" },
    },
  },
});
