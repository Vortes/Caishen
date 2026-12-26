import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { outboxPath } from "./environment";
import {
  expect,
  newTestPassword,
  shellPath,
  type Budgets,
} from "./shell-fixture";

// The link in the newest email to `to` that the test server sent.
async function invitationLink(to: string) {
  let link: string | undefined;
  await expect(async () => {
    for (const file of (await readdir(outboxPath)).sort().reverse()) {
      const email = JSON.parse(
        await readFile(join(outboxPath, file), "utf8"),
      ) as { to: string[]; text: string };
      if (!email.to.includes(to)) continue;
      link = /https?:\/\/\S+\/invite\/[A-Za-z0-9_-]+/.exec(email.text)?.[0];
      if (link) return;
    }
    throw new Error(`No invitation email to ${to} yet.`);
  }).toPass({ timeout: 15_000 });
  return new URL(link!).pathname;
}

// A short stroke across an element, as a finger or mouse would draw it.
export async function stroke(
  page: Page,
  target: Locator,
  to = { x: 0.8, y: 0.6 },
) {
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
  await partner.getByLabel("Password", { exact: true }).fill(newTestPassword());
  await partner.getByRole("button", { name: "Continue", exact: true }).click();
  expect((await codeSent).ok()).toBe(true);
  // Clerk's test addresses take a fixed code.
  await partner.getByLabel("Enter verification code").fill("424242");
}

export async function signInvitation(page: Page, email: string) {
  await page.goto(`${shellPath}/settings/people`);
  // The field can appear before Clerk has loaded the sender's name.
  const write = page.getByRole("button", { name: "Write invitation" });
  await expect(write).toBeEnabled();
  await page.getByLabel("Their email", { exact: true }).fill(email);
  await write.click();
  await page.getByRole("button", { name: "Turn over to sign" }).click();
  await page.getByRole("button", { name: "Sign with my name instead" }).click();
}

export async function sendInvitation(page: Page, email: string) {
  await signInvitation(page, email);
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByText(`Invited ${email}`)).toBeVisible();
  return invitationLink(email);
}

// Send through Settings so a regression that clears the invitation form
// still fails these journeys. Only the invitation spec needs to repeat
// the whole sign-up, card signing and welcome flow in a second browser.
export async function connectPartner({
  page,
  budgets,
  partnerName,
}: {
  page: Page;
  budgets: Pick<Budgets, "newcomer" | "acceptInvitation">;
  partnerName: string;
}) {
  const email = await budgets.newcomer();
  const path = await sendInvitation(page, email);

  const token = path.split("/").at(-1)!;
  const userId = await budgets.acceptInvitation(email, token, partnerName);
  await page.reload();
  await expect(page.getByText(/^Connected with /)).toBeVisible();
  return { userId, email };
}
