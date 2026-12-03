import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import type { Browser, Page } from "@playwright/test";
import { connectPartner } from "./partner-household";
import { expect, shellPath, test } from "./shell-fixture";
import { entries, openRegister, saved, transactionRow } from "./shell-controls";

const editor = (page: Page) =>
  page.getByRole("form", { name: "Edit transaction", exact: true });

async function openTransaction(page: Page, payee: string) {
  await transactionRow(page, payee).getByText(payee).click();
  await page.keyboard.press("e");
  await expect(editor(page)).toBeVisible();
  return editor(page);
}

test("a memo saves with its purchase, shows in its row, and search finds it", async ({
  page,
  budgets,
}) => {
  const budget = await budgets.create({
    purchase: { payee: "Corner Grocer", amount: 4_210 },
  });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  await openRegister(page, budget.account);

  const form = await openTransaction(page, "Corner Grocer");
  await form
    .getByRole("textbox", { name: "Memo", exact: true })
    .fill("Snacks for Maya’s birthday");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toHaveCount(0);
  await saved(page);
  await expect(transactionRow(page, "Corner Grocer")).toContainText(
    "Snacks for Maya’s birthday",
  );

  await page.reload();
  await openRegister(page, budget.account);
  await page
    .getByRole("searchbox", { name: `Search ${budget.account}`, exact: true })
    .fill("maya");
  await expect(entries(page)).toHaveCount(1);
  await expect(transactionRow(page, "Corner Grocer")).toContainText(
    "Snacks for Maya’s birthday",
  );
  await expect(transactionRow(page, "Starting Balance")).toHaveCount(0);
});

test("one click outside an open transaction leaves it, unless it has changes", async ({
  page,
  budgets,
}) => {
  const budget = await budgets.create({
    purchase: { payee: "Corner Grocer", amount: 4_210 },
  });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  await openRegister(page, budget.account);
  const startingBalance = transactionRow(page, "Starting Balance");

  await openTransaction(page, "Corner Grocer");
  await startingBalance.getByText("Starting Balance").click();
  await expect(editor(page)).toHaveCount(0);
  await expect(startingBalance).toHaveAttribute("aria-current", "true");

  const form = await openTransaction(page, "Corner Grocer");
  const memo = form.getByRole("textbox", { name: "Memo", exact: true });
  await memo.fill("Snacks");
  await startingBalance.getByText("Starting Balance").click();
  await expect(
    form.getByText("Save or cancel this transaction first."),
  ).toBeVisible();
  await expect(memo).toHaveValue("Snacks");
  await expect(startingBalance).not.toHaveAttribute("aria-current", "true");
});

// A browser of the partner's own, signed in, on a screen wide enough for
// the Memo column.
async function asPartner(
  browser: Browser,
  baseURL: string | undefined,
  email: string,
  journey: (partner: Page) => Promise<void>,
) {
  const context = await browser.newContext({
    baseURL,
    reducedMotion: "reduce",
    timezoneId: "America/Los_Angeles",
    locale: "en-US",
    viewport: { width: 1440, height: 1000 },
  });
  try {
    const partner = await context.newPage();
    await setupClerkTestingToken({ page: partner });
    await partner.goto(shellPath);
    await clerk.signIn({ page: partner, emailAddress: email });
    await expect(
      partner.getByRole("heading", { name: "Plan", exact: true }),
    ).toBeVisible();
    await journey(partner);
  } finally {
    await context.close();
  }
}

test("a shared purchase's memo is the partners' to edit, and both see it", async ({
  page,
  browser,
  budgets,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const budget = await budgets.create();
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  const jordan = await connectPartner({
    page,
    browser,
    baseURL,
    budgets,
    partnerName: "Jordan",
  });

  // Jordan pays for parking that's all yours, with a note on it.
  await asPartner(browser, baseURL, jordan.email, async (partner) => {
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
    await form
      .getByRole("combobox", { name: "Date", exact: true })
      .fill(budget.date);
    await form.getByLabel("Payee", { exact: true }).fill("Platinum Parking");
    await form.getByLabel("Outflow", { exact: true }).fill("71");
    await form.getByRole("button", { name: /^Share/ }).click();
    await partner
      .getByRole("dialog", { name: "Who this is for", exact: true })
      .getByRole("group", { name: "How much is for Caishen E2E", exact: true })
      .getByRole("button", { name: /^All of it/ })
      .click();
    await form
      .getByRole("textbox", { name: "Memo", exact: true })
      .fill("Garage on 5th");
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await saved(partner);
  });

  // You see Jordan's note in their ledger, and add to it.
  await page.goto(shellPath);
  await page
    .getByRole("navigation", { name: "Budget navigation" })
    .getByRole("link", { name: /^Jordan/ })
    .click();
  const entry = page
    .getByRole("group", { name: "Jordan ledger", exact: true })
    .getByRole("button", { name: /Platinum Parking/ });
  await expect(entry).toContainText("Garage on 5th");
  // The first click selects the entry; the second opens it.
  await entry.getByText("Platinum Parking").click();
  await entry.getByText("Platinum Parking").click();
  const form = page.getByRole("form", {
    name: "Edit shared entry",
    exact: true,
  });
  const memo = form.getByRole("textbox", { name: "Memo", exact: true });
  await expect(memo).toHaveValue("Garage on 5th");
  await memo.fill("Garage on 5th, two hours");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByText("Saved the memo on Platinum Parking. Jordan sees it too."),
  ).toBeVisible();
  await expect(entry).toContainText("Garage on 5th, two hours");

  // Jordan sees your edit on their purchase.
  await asPartner(browser, baseURL, jordan.email, async (partner) => {
    await openRegister(partner, "Jordan checking");
    await expect(transactionRow(partner, "Platinum Parking")).toContainText(
      "Garage on 5th, two hours",
    );
  });
});
