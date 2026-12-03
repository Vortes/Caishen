import type { Page } from "@playwright/test";
import { connectBank } from "./bank-link-fixture";
import { expect, shellPath, test } from "./shell-fixture";
import {
  notifications,
  openRegister,
  saved,
  transactions,
} from "./shell-controls";

const account = "Card checking";
// One of the two Amazon orders the bank brings, told apart by its amount.
const order = (page: Page, amount: string) =>
  transactions(page).filter({ hasText: "Amazon" }).filter({ hasText: amount });
// The order's row with the controls beside it: its checkbox and Share.
const line = (page: Page, amount: string) =>
  order(page, amount).locator("xpath=..");
const momsShare = (page: Page, amount: string, share: string) =>
  line(page, amount).getByRole("button", {
    name: `Mom’s share of Amazon: ${share}. Change`,
    exact: true,
  });

test("an order shared half is remembered as half of the payee's next bank import, not as the same dollars", async ({
  page,
  budgets,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const budget = await budgets.create();
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const bank = await connectBank(page, baseURL!, {
    account,
    transactions: [
      { date, amount: 20, name: "Amazon" },
      { date, amount: 50.01, name: "Amazon" },
    ],
  });
  await bank.sync();
  await page.reload();
  await openRegister(page, account);
  for (const amount of ["$20.00", "$50.01"])
    await expect(order(page, amount)).toContainText("Needs category");

  // Half of the $20.00 order is Mom's; the rest is Groceries.
  await line(page, "$20.00")
    .getByRole("button", { name: "Share Amazon", exact: true })
    .click();
  const picker = page.getByRole("dialog", {
    name: "Who this is for",
    exact: true,
  });
  await picker
    .getByRole("combobox", { name: "Who is this for", exact: true })
    .fill("Mom");
  await expect(
    picker.getByRole("option", { name: "New person “Mom”", exact: true }),
  ).toBeVisible();
  await picker
    .getByRole("group", { name: "How much is for Mom", exact: true })
    .getByRole("button", { name: /^Half/ })
    .click();
  const editor = page.getByRole("form", {
    name: "Edit transaction",
    exact: true,
  });
  const category = editor.getByRole("combobox", {
    name: "Category",
    exact: true,
  });
  await category.fill(budget.category);
  await category.press("Enter");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(momsShare(page, "$20.00", "$10.00")).toBeVisible();
  await saved(page);

  // The $50.01 order, still waiting, takes Groceries and Mom's half from
  // what Amazon was last time. Approving it books $25.00 to Mom.
  await expect(order(page, "$50.01")).toContainText(budget.category);
  await line(page, "$50.01")
    .getByRole("checkbox", { name: "Select Amazon", exact: true })
    .check();
  await page
    .getByRole("toolbar", { name: "Selected transactions" })
    .getByRole("button", { name: "Approve (1)", exact: true })
    .click();
  await expect(momsShare(page, "$50.01", "$25.00")).toBeVisible();
  // Shown once the server has the approval.
  await expect(
    notifications(page).getByText("Approved Amazon", { exact: true }),
  ).toBeVisible();

  await page.reload();
  await openRegister(page, account);
  await expect(momsShare(page, "$20.00", "$10.00")).toBeVisible();
  await expect(momsShare(page, "$50.01", "$25.00")).toBeVisible();
});
