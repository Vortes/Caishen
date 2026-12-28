import {
  accountBalance,
  accountLink,
  available,
  editAssigned,
  inactiveAccounts,
  manageAccount,
  openInactiveAccount,
  openRegister,
  readyToAssign,
  reloadBudget,
  saved,
  transactionRow,
  transactions,
} from "./shell-controls";
import { expect, shellPath, test } from "./shell-fixture";

test("only a right-click offers account actions, and a zero-balance account can be restored", async ({
  page,
  budgets,
}) => {
  const account = "Old checking";
  const budget = await budgets.create({
    additionalAccounts: [
      { id: "old", name: account, kind: "cash", openingBalance: 0 },
    ],
  });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  await accountLink(page, account).dblclick();
  await expect(
    page.getByRole("heading", { name: account, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Archive account" }),
  ).toHaveCount(0);
  await openRegister(page, budget.account);
  await accountLink(page, account).click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Exclude from budget" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: budget.account, exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menuitem", { name: "Archive account" }),
  ).toHaveCount(0);

  const dialog = await manageAccount(page, account, "Archive account");
  await dialog.getByRole("button", { name: /Archive account/i }).click();
  await saved(page);
  await reloadBudget(page, budget);
  await expect(readyToAssign(page)).toHaveText("$700.00");
  await openInactiveAccount(page, account);
  await expect(transactions(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Restore account/i })
    .click();
  await saved(page);
  await reloadBudget(page, budget);
  await expect(inactiveAccounts(page)).toHaveCount(0);
  await openRegister(page, account);
  await expect(
    page.getByRole("button", { name: "Add transaction" }),
  ).toBeEnabled();
  await expect(transactions(page)).toHaveCount(1);
});

test("excluding a mistaken account previews the shortfall and keeps its history only in its own register", async ({
  page,
  budgets,
}) => {
  const payee = "Corner market";
  const budget = await budgets.create({
    purchase: { payee, amount: 2_500 },
    additionalAccounts: [
      { id: "other", name: "Household", kind: "cash", openingBalance: 10_000 },
    ],
  });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  await expect(readyToAssign(page)).toHaveText("$800.00");
  const dialog = await manageAccount(
    page,
    budget.account,
    "Exclude from budget",
  );
  await expect(dialog).toContainText("-$200.00");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(readyToAssign(page)).toHaveText("$800.00");
  await manageAccount(page, budget.account, "Exclude from budget");
  await dialog.getByRole("button", { name: "Exclude account" }).click();
  await saved(page);
  await reloadBudget(page, budget);
  await expect(readyToAssign(page)).toHaveText("-$200.00");
  await expect(available(page, budget.category)).toContainText("$200.00");
  await openRegister(page, "All accounts");
  await expect(transactionRow(page, "Starting Balance")).toHaveCount(1);
  await expect(transactionRow(page, payee)).toHaveCount(0);
  await openInactiveAccount(page, budget.account);
  await page.getByPlaceholder(`Search ${budget.account}`).fill(payee);
  await expect(transactions(page)).toHaveCount(1);
  await transactionRow(page, payee)
    .getByText(payee, { exact: true })
    .dblclick();
  await expect(
    page.getByRole("form", { name: "Edit transaction" }),
  ).toHaveCount(0);
});

test("archiving a nonzero account needs explicit confirmation and preserves its spending", async ({
  page,
  budgets,
}) => {
  const payee = "Station cafe";
  const budget = await budgets.create({ purchase: { payee, amount: 2_500 } });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  const dialog = await manageAccount(page, budget.account, "Archive account");
  await expect(dialog).toContainText("$975.00");
  const archive = dialog.getByRole("button", { name: /archive/i });
  await expect(archive).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  await expect(dialog).toContainText("-$275.00");
  await archive.click();
  await saved(page);
  await reloadBudget(page, budget);
  await expect(readyToAssign(page)).toHaveText("-$275.00");
  await expect(available(page, budget.category)).toContainText("$175.00");
  await openRegister(page, "All accounts");
  await expect(transactionRow(page, payee)).toHaveCount(1);
  await expect(
    page.getByRole("checkbox", { name: `Select ${payee}` }),
  ).toHaveCount(0);
  await openInactiveAccount(page, budget.account);
  await expect(
    transactionRow(page, "Closing balance adjustment"),
  ).toContainText("$975.00");
  await expect(transactions(page)).toHaveCount(3);
});

test("a transfer blocks exclusion and points to the entry without changing either balance", async ({
  page,
  budgets,
}) => {
  const budget = await budgets.create({
    additionalAccounts: [
      { id: "savings", name: "Savings", kind: "cash", openingBalance: 0 },
    ],
    transfer: { to: "savings", amount: 5_000 },
  });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  const dialog = await manageAccount(page, "Savings", "Exclude from budget");
  await expect(dialog).toContainText("Transfer from Checking");
  await expect(
    dialog.getByRole("button", {
      name: "Exclude account",
      disabled: false,
    }),
  ).toHaveCount(0);
  await dialog.getByText("Transfer from Checking").click();
  await expect(dialog).toHaveCount(0);
  await expect(transactionRow(page, "Transfer from Checking")).toContainText(
    "$50.00",
  );
  await expect(accountBalance(page)).toHaveText("$50.00");
  await openRegister(page, budget.account);
  await expect(accountBalance(page)).toHaveText("$950.00");
});

test("a card's reserved payment stays put until the user chooses to move it", async ({
  page,
  budgets,
}) => {
  const card = "Travel card";
  const budget = await budgets.create({
    additionalAccounts: [
      { id: "card", name: card, kind: "credit", openingBalance: 0 },
    ],
  });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  const input = await editAssigned(page, "Travel card payment");
  await input.fill("42");
  await input.press("Enter");
  await saved(page);
  await reloadBudget(page, budget);
  await expect(readyToAssign(page)).toHaveText("$658.00");
  const dialog = await manageAccount(page, card, "Archive account");
  const move = dialog.getByRole("checkbox", { name: /move/i });
  await expect(move).not.toBeChecked();
  await expect(dialog).toContainText("$42.00");
  await move.check();
  await dialog.getByRole("button", { name: "Move to Ready to Assign" }).click();
  await expect(dialog).toContainText("$700.00");
  await dialog.getByRole("button", { name: "Move and archive" }).click();
  await saved(page);
  await reloadBudget(page, budget);
  await expect(readyToAssign(page)).toHaveText("$700.00");
  await expect(available(page, "Travel card payment")).toHaveCount(0);
  await openInactiveAccount(page, card);
  await expect(transactions(page)).toHaveCount(1);
});
