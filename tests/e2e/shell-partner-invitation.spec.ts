import {
  asPartner,
  sendInvitation,
  signInvitation,
  signUp,
  withPartnerPage,
  createPartnerBudget,
} from "./partner-household";
import { expect, test, shellPath } from "./shell-fixture";

test("an invitation sent from Settings becomes a shared budget for someone new", async ({
  page,
  budgets,
  browser,
  baseURL,
}) => {
  const sender = await budgets.create({ name: "Sender budget" });
  const email = await budgets.newcomer();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(shellPath);
  await budgets.signIn(page, sender);
  const link = await sendInvitation(page, email, baseURL);

  await withPartnerPage(browser, baseURL, async (partner) => {
    await partner.goto(link.href);
    await expect(
      partner.getByRole("heading", {
        name: "Caishen E2E invited you to share a budget",
      }),
    ).toBeVisible();
    await expect(partner.getByLabel("Email address")).toHaveValue(email);
    await expect(
      partner.getByRole("link", { name: "Sign in" }),
    ).toHaveAttribute("href", new RegExp(`${link.pathname}\\?sign-in$`));
    await signUp(partner);

    // Back on the link, signed in: the card waits for a tap, then for ink.
    await expect(partner).toHaveURL(link.href);
    const userId = await budgets.claim(email);
    await signInvitation(partner, "new");

    // The clouds part onto setting up a budget, which accepts the invitation.
    await expect(
      partner.getByRole("heading", {
        name: "Caishen invited you. Let’s set up your budget.",
      }),
    ).toBeVisible({ timeout: 30_000 });
    // Reopening the link carries on with the setup.
    await partner.reload();
    await expect(
      partner.getByRole("heading", {
        name: "Caishen invited you. Let’s set up your budget.",
      }),
    ).toBeVisible();
    await createPartnerBudget(
      partner,
      "Alex Newcomer",
      "Newcomer budget",
      userId,
      budgets.syncProfile,
    );
    await expect(partner.getByText(/^Connected with Caishen/)).toBeVisible();
    await partner.getByRole("button", { name: "Open my budget" }).click();
    await expect(
      partner.getByRole("heading", { name: "Plan", exact: true }),
    ).toBeVisible();
  });

  // The link is spent, and the sender sees their partner.
  const visitor = await browser.newPage({ baseURL });
  try {
    await visitor.goto(link.href);
    await expect(
      visitor.getByRole("heading", {
        name: "This invitation was already accepted",
      }),
    ).toBeVisible();
  } finally {
    await visitor.close();
  }
  await page.reload();
  // The one invitation names whoever accepts as the household's partner,
  // by the first name they gave, on Caishen and not among other people.
  await expect(
    page.getByText("Connected with Alex", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Invite someone to Caishen", { exact: true }),
  ).toHaveCount(0);
  const others = page.getByRole("region", {
    name: "Other people",
    exact: true,
  });
  await expect(others).toBeVisible();
  await expect(others.getByText(/Alex/)).toHaveCount(0);
  await page.getByRole("link", { name: "Back to app", exact: true }).click();
  await expect(
    page
      .getByRole("navigation", { name: "Budget navigation" })
      .getByRole("link", { name: /^Alex/ }),
  ).toBeVisible();
});

test("someone with a budget sees the household merge warning before signing", async ({
  page,
  budgets,
  browser,
  baseURL,
}) => {
  const sender = await budgets.create({ name: "Sender budget" });
  const recipient = await budgets.create({ name: "Existing budget" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(shellPath);
  await budgets.signIn(page, sender);
  const link = await sendInvitation(page, recipient.email, baseURL);

  await asPartner(browser, baseURL, recipient.email, async (partner) => {
    await partner.goto(link.href);
    await signInvitation(partner, "existing");
    await expect(
      partner.getByText(recipient.name, { exact: true }),
    ).toBeVisible();
  });
  await page.reload();
  await expect(page.getByText(/^Connected with Caishen/)).toBeVisible();
});
