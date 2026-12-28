import nextEnv from "@next/env";
import { defineConfig, type PlaywrightTestConfig } from "@playwright/test";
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

export function playwrightConfig(
  suite: "shell" | "bank-link",
  projects: PlaywrightTestConfig["projects"],
) {
  nextEnv.loadEnvConfig(process.cwd(), true);
  const bank = suite === "bank-link";
  const environment = e2eEnvironment({
    ...process.env,
    PLAYWRIGHT_BASE_URL:
      process.env.PLAYWRIGHT_BASE_URL ??
      (bank ? "http://localhost:3212" : undefined),
  });
  if (bank) process.env.PLAYWRIGHT_BASE_URL = environment.baseURL;
  const fixture = bank ? "bank-fetch-fixture.mjs" : "resend-fetch-fixture.mjs";

  return defineConfig({
    testDir: "./tests/e2e",
    globalSetup: "./tests/e2e/global-setup.ts",
    outputDir: "./.next/cache/playwright/test-results",
    // Four simultaneous sign-ins can exhaust Clerk's development quota,
    // including requests needed for cleanup. CI selects one worker per job.
    workers: 2,
    retries: 0,
    timeout: 120_000,
    expect: { timeout: 15_000 },
    // One line per spec with its duration, and in CI a note on each failure
    // beside the code.
    reporter: process.env.CI ? [["list"], ["github"]] : "list",
    projects,
    webServer: {
      env: {
        CLERK_WEBHOOK_SIGNING_SECRET: clerkWebhookSecret,
        // Email goes to files the specs can open, never to Resend.
        NODE_OPTIONS: `--import=${pathToFileURL(resolve("tests/e2e", fixture)).href}`,
        CAISHEN_E2E_OUTBOX: resolve(outboxPath),
        RESEND_API_KEY: "e2e-resend-key",
        EMAIL_FROM: "Caishen <invites@caishen.example>",
        APP_BASE_URL: environment.baseURL,
        NEXT_DIST_DIR: buildDir,
        ...(bank && {
          CAISHEN_E2E_PLAID_FIXTURE: "1",
          PLAID_CLIENT_ID: "e2e-plaid-client",
          PLAID_SECRET: "e2e-plaid-secret",
          PLAID_ENV: "sandbox",
          PLAID_REDIRECT_URI: "",
        }),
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
}
