import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, Locator, Page } from "@playwright/test";
import { z } from "zod";
import { openRegister, saved } from "./shell-controls";
import { outboxPath } from "./environment";
import { expect, shellPath } from "./shell-fixture";

const messageSchema = z.object({ to: z.array(z.string()), text: z.string() });

async function invitationLink(to: string, baseURL: string | undefined) {
  let text = "";
  await expect(async () => {
    const malformed: string[] = [];
    for (const file of (await readdir(outboxPath)).sort().reverse()) {
      if (!file.endsWith(".json")) continue;
      const content = await readFile(join(outboxPath, file), "utf8");
      try {
        const email = messageSchema.parse(JSON.parse(content));
        if (!email.to.includes(to)) continue;
        text = email.text;
        return;
      } catch {
        malformed.push(file);
      }
    }
    if (malformed.length)
      throw new Error(`Malformed outbox records: ${malformed.join(", ")}`);
    throw new Error(`No invitation email to ${to} yet.`);
  }).toPass({ timeout: 15_000 });
  const address = /https?:\/\/\S+/.exec(text)?.[0];
  if (!address) throw new Error("Missing invitation URL.");
  const link = new URL(address);
  expect(link.origin).toBe(baseURL);
  expect(link.pathname).toMatch(/^\/invite\/[A-Za-z0-9_-]+$/);
  expect(address).toBe(`${baseURL}${link.pathname}`);
  return link;
}

// A short stroke across an element, as a finger or mouse would draw it.
async function stroke(page: Page, target: Locator, to = { x: 0.8, y: 0.6 }) {
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * to.x, box.y + box.height * to.y, {
    steps: 12,
  });
  await page.mouse.up();
}

// Finishes Clerk's sign-up form for the address it already holds. Clerk shows
// the code box while it is still sending the code, and refuses a code typed
// before then. A person waits for the email; this waits for the send.
export async function signUp(partner: Page) {
  const codeSent = partner.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/prepare_verification"),
  );
  await partner
    .getByLabel("Password", { exact: true })
    .fill(`Caishen!${randomUUID()}`);
  await partner.getByRole("button", { name: "Continue", exact: true }).click();
  expect((await codeSent).ok()).toBe(true);
  // Clerk's test addresses take a fixed code.
  await partner.getByLabel("Enter verification code").fill("424242");
}

export async function sendInvitation(
  page: Page,
  email: string,
  baseURL: string | undefined,
) {
  await page.goto(`${shellPath}/settings/people`);
  await page.getByLabel("Their email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Write invitation" }).click();
  await page.getByRole("button", { name: "Turn over to sign" }).click();
  await page.getByRole("button", { name: "Sign with my name instead" }).click();
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText(`Invited ${email}`)).toBeVisible();
  return invitationLink(email, baseURL);
}

export async function withPartnerPage(
  browser: Browser,
  baseURL: string | undefined,
  journey: (partner: Page) => Promise<void>,
  viewport?: { width: number; height: number },
) {
  const context = await browser.newContext({
    baseURL,
    viewport,
    reducedMotion: "reduce",
    timezoneId: "America/Los_Angeles",
    locale: "en-US",
  });
  try {
    const partner = await context.newPage();
    await setupClerkTestingToken({ page: partner });
    await journey(partner);
  } finally {
    await context.close();
  }
}

export async function signInvitation(
  partner: Page,
  budget: "new" | "existing",
) {
  await partner
    .getByRole("img", { name: "Caishen sent you something" })
    .click();
  const pen = partner.locator("rect[class*='signZone']");
  await expect(pen).toBeVisible();
  const card = partner.getByRole("img", { name: /wants to share a budget/ });
  const warning = card.getByText("Signing merges", { exact: true });
  if (budget === "existing") {
    await expect(card).toHaveAccessibleDescription(
      "Signing merges your budget into their household.",
    );
    await expect(warning).toBeVisible();
  } else {
    await expect(card).not.toHaveAccessibleDescription(/Signing merges/);
    await expect(warning).toHaveCount(0);
  }
  await stroke(partner, pen);
  await partner.getByRole("button", { name: "Sign", exact: true }).click();
  const half = partner.locator("rect[class*='draggable']");
  await expect(half).toBeVisible();
  await stroke(partner, half, { x: -1.5, y: -1.5 });
}

export async function createPartnerBudget(
  partner: Page,
  partnerName: string,
  budgetName: string,
  userId: string,
  syncProfile: (userId: string) => Promise<void>,
) {
  await partner.getByLabel("Your name").fill(partnerName);
  await partner.getByLabel("Budget name").fill(budgetName);
  await partner.getByRole("button", { name: "Create my budget" }).click();
  await expect(
    partner.getByRole("heading", { name: "A few questions about you" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(partner).toHaveURL(/\/welcome$/);
  await syncProfile(userId);
  await partner.getByRole("button", { name: "Skip for now" }).click();
  await partner.getByRole("button", { name: "Skip for now" }).click();
}

// Leaves the sender on the reloaded People settings page.
export async function connectPartner({
  page,
  browser,
  baseURL,
  budgets,
  partnerName,
}: {
  page: Page;
  browser: Browser;
  baseURL: string | undefined;
  budgets: {
    newcomer: () => Promise<string>;
    claim: (email: string) => Promise<string>;
    syncProfile: (userId: string) => Promise<void>;
  };
  partnerName: string;
}) {
  const email = await budgets.newcomer();
  const link = await sendInvitation(page, email, baseURL);
  await withPartnerPage(browser, baseURL, async (partner) => {
    await partner.goto(link.href);
    await signUp(partner);
    await expect(partner).toHaveURL(link.href);
    const userId = await budgets.claim(email);
    await signInvitation(partner, "new");
    const setup = partner.getByRole("heading", {
      name: /Let’s set up your budget\.$/,
    });
    await expect(setup).toBeVisible({ timeout: 30_000 });
    // Reopened, the setup is settled, so what's typed stays typed.
    await partner.reload();
    await expect(setup).toBeVisible();
    await createPartnerBudget(
      partner,
      partnerName,
      `${partnerName} budget`,
      userId,
      budgets.syncProfile,
    );
    await expect(partner.getByText(/^Connected with /)).toBeVisible();
  });
  await page.reload();
  await expect(page.getByText(/^Connected with /)).toBeVisible();
  return { email };
}

export async function asPartner(
  browser: Browser,
  baseURL: string | undefined,
  email: string,
  journey: (partner: Page) => Promise<void>,
  viewport?: { width: number; height: number },
) {
  await withPartnerPage(
    browser,
    baseURL,
    async (partner) => {
      await partner.goto(shellPath);
      await clerk.signIn({ page: partner, emailAddress: email });
      await expect(
        partner.getByRole("heading", { name: "Plan", exact: true }),
      ).toBeVisible();
      await journey(partner);
    },
    viewport,
  );
}

export async function addJordanChecking(partner: Page) {
  await partner
    .getByRole("button", { name: "Add account", exact: true })
    .click();
  const account = partner.getByRole("form", { name: "Add account" });
  await account.getByLabel("Account name").fill("Jordan checking");
  await account.getByLabel("Opening balance").fill("500");
  await account
    .getByRole("button", { name: "Add account", exact: true })
    .click();
  await openRegister(partner, "Jordan checking");
}

// Your partner pays for something that's all yours and shares it with you,
// so none of it needs a category in their budget.
export async function sharePurchase(
  partner: Page,
  date: string,
  payee: string,
  outflow: string,
  memo?: string,
) {
  await partner
    .getByRole("button", { name: "Add transaction", exact: true })
    .click();
  const form = partner.getByRole("form", {
    name: "New transaction",
    exact: true,
  });
  await partner
    .getByRole("dialog", { name: "Date calendar", exact: true })
    .press("Escape");
  await form.getByRole("combobox", { name: "Date", exact: true }).fill(date);
  await form.getByLabel("Payee", { exact: true }).fill(payee);
  await form.getByLabel("Outflow", { exact: true }).fill(outflow);
  await form.getByRole("button", { name: /^Share/ }).click();
  await partner
    .getByRole("dialog", { name: "Who this is for", exact: true })
    .getByRole("button", {
      name: "Share all of it with Caishen E2E",
      exact: true,
    })
    .click();
  if (memo !== undefined)
    await form.getByRole("textbox", { name: "Memo", exact: true }).fill(memo);
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await saved(partner);
}
