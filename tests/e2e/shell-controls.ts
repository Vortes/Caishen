import { expect, type Page } from "@playwright/test";
import type { TestBudget } from "./shell-fixture";
import { monthNavigation } from "./calendar";

export const available = (page: Page, category: string) =>
  page.getByRole("button", { name: new RegExp(`available in ${category}\\.`) });
const payeeCell = (page: Page, payee: string | RegExp) =>
  page.locator('[data-column="payee"]').getByText(payee, { exact: true });

export function transactionRow(
  page: Page,
  payee: string | RegExp,
  amount?: string,
) {
  const rows = transactions(page).filter({ has: payeeCell(page, payee) });
  return amount
    ? rows.filter({ has: page.getByText(amount, { exact: true }) })
    : rows;
}

export const assigned = (page: Page, category: string) =>
  page.getByRole("button", {
    name: new RegExp(`assigned to ${category}\\. Edit assigned amount$`),
  });
export const readyToAssign = (page: Page) =>
  page
    .getByRole("complementary", { name: "Details", exact: true })
    .locator("section")
    .filter({ has: page.getByText("Ready to Assign", { exact: true }) })
    .locator("strong");
export const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
export const transactions = (page: Page) =>
  page
    .getByRole("group", { name: "Transactions", exact: true })
    .locator("[data-transaction-row]");
// An account's rows besides the Starting Balance every account opens with.
export const entries = (page: Page) =>
  transactions(page).filter({ hasNot: payeeCell(page, "Starting Balance") });
export const accountBalance = (page: Page) =>
  page
    .locator("dl > div")
    .filter({ has: page.getByText("Working balance", { exact: true }) })
    .locator("dd");

export async function fillPurchase(
  page: Page,
  budget: TestBudget,
  payee: string,
  outflow: string,
) {
  await page
    .getByRole("button", { name: "Add transaction", exact: true })
    .click();
  const form = page.getByRole("form", { name: "New transaction", exact: true });
  await page
    .getByRole("dialog", { name: "Date calendar", exact: true })
    .press("Escape");
  // Type the captured date; a calendar opened after midnight may show a
  // different month from the one in which this journey began.
  await form
    .getByRole("combobox", { name: "Date", exact: true })
    .fill(budget.date);
  await form.getByLabel("Payee", { exact: true }).fill(payee);
  const category = form.getByRole("combobox", {
    name: "Category",
    exact: true,
  });
  await category.fill(budget.category);
  await category.press("Enter");
  await form.getByLabel("Outflow", { exact: true }).fill(outflow);
  return form;
}

export async function saved(page: Page) {
  // The confirmation, with Undo, shows once the server has the change.
  await expect(
    notifications(page).getByRole("button", { name: "Undo", exact: true }),
  ).toBeEnabled();
}

export async function savePersonalCategory(page: Page, name: string) {
  const editor = page.getByRole("form", {
    name: "Edit transaction",
    exact: true,
  });
  const category = editor.getByRole("combobox", {
    name: "Category",
    exact: true,
  });
  await category.fill(name);
  await category.press("Enter");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toHaveCount(0);
}

export async function editAssigned(page: Page, category: string) {
  await assigned(page, category).click();
  return page.getByRole("textbox", { name: `Assigned amount for ${category}` });
}

export async function showMonth(page: Page, month: string) {
  const picker = page.getByRole("button", { name: /, choose a month$/ });
  await expect(picker).toBeVisible();
  const navigation = monthNavigation((await picker.innerText()).trim(), month);
  for (let step = 0; step < navigation.steps; step++) {
    const previous = await picker.innerText();
    await page
      .getByRole("button", { name: navigation.direction, exact: true })
      .click();
    await expect(picker).not.toHaveText(previous);
  }
  await expect(picker).toHaveText(navigation.label);
}

export async function reloadBudget(page: Page, budget: TestBudget) {
  await page.reload();
  // These data checks run from Plan; a reload now preserves the current screen.
  const navigation = await budgetNavigation(page);
  await navigation.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Plan", exact: true }),
  ).toBeVisible();
  await showMonth(page, budget.month);
}

export async function openRegister(page: Page, account: string) {
  const navigation = await budgetNavigation(page);
  await navigation
    .getByRole("link", { name: new RegExp(`^${account}`) })
    .click();
  await expect(
    page.getByRole("heading", { name: account, exact: true }),
  ).toBeVisible();
}

async function budgetNavigation(page: Page) {
  // Every loaded screen titles itself; the loading skeleton doesn't.
  await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
  const navigation = page.getByRole("navigation", {
    name: "Budget navigation",
  });
  if (!(await navigation.isVisible()))
    await page
      .getByRole("button", { name: "Show sidebar", exact: true })
      .first()
      .click();
  return navigation;
}

const accountNavigation = (page: Page) =>
  page.getByRole("navigation", { name: "Budget navigation" });
export const accountLink = (page: Page, account: string) =>
  accountNavigation(page).getByRole("link", {
    name: new RegExp(`^${account}`),
  });
export const inactiveAccounts = (page: Page) =>
  accountNavigation(page).getByRole("button", { name: /Inactive accounts/i });

export async function manageAccount(
  page: Page,
  account: string,
  action: "Archive account" | "Exclude from budget",
) {
  await accountLink(page, account).click({ button: "right" });
  await page.getByRole("menuitem", { name: action }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(account);
  return dialog;
}

export async function openInactiveAccount(page: Page, account: string) {
  const toggle = inactiveAccounts(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(accountLink(page, account)).toHaveCount(0);
  await toggle.click();
  await openRegister(page, account);
  await expect(
    page.getByRole("button", { name: "Add transaction" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Reconcile", exact: true }),
  ).toHaveCount(0);
}
