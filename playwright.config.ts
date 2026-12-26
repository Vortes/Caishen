import nextEnv from "@next/env";
import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildDir,
  e2eEnvironment,
  outboxPath,
  serverCommand,
  shellPath,
} from "./tests/e2e/environment";
import { clerkWebhookSecret } from "./tests/e2e/clerk-webhook-fixture";

nextEnv.loadEnvConfig(process.cwd(), true);
const environment = e2eEnvironment(process.env);

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  outputDir: "./.next/cache/playwright/test-results",
  // Every journey creates real development identities. Four simultaneous
  // sign-ins can exhaust Clerk's quota, including requests for cleanup.
  workers: 2,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  // One line per spec with its duration, and in CI a note on each failure
  // beside the code.
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  projects: [
    {
      name: "critical-shell",
      testMatch: "shell-*.spec.ts",
      // This spec compares painted glyphs pixel for pixel. Text is drawn
      // differently on each system, and the pixels were matched on macOS,
      // where the app is built and reviewed.
      testIgnore:
        process.platform === "darwin"
          ? []
          : "shell-register-edit-in-place.spec.ts",
    },
    { name: "api-smoke", testMatch: "api-authorization.spec.ts" },
  ],
  webServer: {
    env: {
      CLERK_WEBHOOK_SIGNING_SECRET: clerkWebhookSecret,
      // Email goes to files the specs can open, never to Resend.
      NODE_OPTIONS: `--import=${pathToFileURL(resolve("tests/e2e/resend-fetch-fixture.mjs")).href}`,
      CAISHEN_E2E_OUTBOX: resolve(outboxPath),
      RESEND_API_KEY: "e2e-resend-key",
      EMAIL_FROM: "Caishen <invites@caishen.example>",
      APP_BASE_URL: environment.baseURL,
      NEXT_DIST_DIR: buildDir,
    },
    command: serverCommand(environment),
    url: `${environment.baseURL}${shellPath}`,
    reuseExistingServer: false,
    // The build comes first, and takes a few minutes on a CI runner.
    timeout: 300_000,
  },
  use: {
    baseURL: environment.baseURL,
    channel: "chrome",
    viewport: { width: 1440, height: 1000 },
    timezoneId: "America/Los_Angeles",
    locale: "en-US",
    actionTimeout: 15_000,
    screenshot: "only-on-failure",
  },
});
