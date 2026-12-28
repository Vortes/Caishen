/**
 * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially useful
 * for Docker builds.
 */
import "./src/env.js";
import {
  PHASE_DEVELOPMENT_SERVER,
  PHASE_PRODUCTION_BUILD,
} from "next/constants.js";

// Compile the small document script separately from the main application.
// A production server starting up only serves the already-built result.
async function budgetScript() {
  const { build } = await import("esbuild");
  const { outputFiles } = await build({
    entryPoints: ["src/components/sync/boot.ts"],
    bundle: true,
    minify: true,
    write: false,
    target: "es2020",
  });
  return outputFiles[0]?.text;
}

/**
 * @param {string} phase
 * @param {{ defaultConfig: import("next").NextConfig }} options
 * @returns {Promise<import("next").NextConfig>}
 */
export default async function config(phase, { defaultConfig }) {
  const isBuild = phase === PHASE_PRODUCTION_BUILD;
  const ciBrowserBuild =
    isBuild &&
    process.env.GITHUB_ACTIONS === "true" &&
    process.env.NEXT_DIST_DIR === ".next/cache/e2e-build";
  // Build workers each load the app to collect page data and render pages.
  // Keep the framework's lower defaults on small runners.
  const pageWorkers = defaultConfig.experimental?.cpus ?? 1;
  return {
    devIndicators: false,
    distDir: process.env.NEXT_DIST_DIR ?? ".next",
    experimental: {
      ...(isBuild && pageWorkers > 3 ? { cpus: 3 } : {}),
      ...(ciBrowserBuild ? { parallelServerBuildTraces: true } : {}),
    },
    env: {
      CAISHEN_BOOT:
        isBuild || phase === PHASE_DEVELOPMENT_SERVER
          ? await budgetScript()
          : undefined,
      // The build the browser names on every pull (src/components/sync).
      CAISHEN_BUILD: process.env.VERCEL_GIT_COMMIT_SHA ?? "development",
    },
  };
}
