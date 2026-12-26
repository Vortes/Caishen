import { expect, test, shellPath } from "./shell-fixture";
import {
  accountBalance,
  openRegister,
  readyToAssign,
  reloadBudget,
  saved,
  transactionRow,
} from "./shell-controls";

test("confirming a matching cleared balance locks the account's cleared transactions", async ({
  page,
  budgets,
}) => {
  const budget = await budgets.create({
    purchase: { payee: "Corner market", amount: 2_500 },
  });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  await openRegister(page, budget.account);
  await expect(page.getByText("Never reconciled")).toBeVisible();
  const toggles = page.getByRole("button", {
    name: "Mark uncleared",
    exact: true,
  });
  await expect(toggles).toHaveCount(2);
  for (const toggle of await toggles.all()) await expect(toggle).toBeEnabled();

  await page.getByRole("button", { name: "Reconcile", exact: true }).click();
  const flow = page.getByRole("dialog", {
    name: `Reconcile ${budget.account}`,
  });
  await expect(flow).toContainText("$975.00Cleared in Caishen");
  await flow.getByRole("button", { name: "Yes, it matches" }).click();
  await expect(flow).toHaveCount(0);
  await saved(page);

  await reloadBudget(page, budget);
  await openRegister(page, budget.account);
  await expect(page.getByText("Reconciled today")).toBeVisible();
  const changeStatus = page.getByRole("button", {
    name: /^Mark (un)?cleared$/,
  });
  await expect(changeStatus).toHaveCount(0);
  for (const payee of ["Starting Balance", "Corner market"]) {
    const row = transactionRow(page, payee);
    await expect(row.getByLabel("Reconciled")).toBeVisible();
    await row.getByText(payee, { exact: true }).dblclick();
    const editor = page.getByRole("form", {
      name: "Edit transaction",
      exact: true,
    });
    await expect(editor).toBeVisible();
    await expect(changeStatus).toHaveCount(0);
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editor).toHaveCount(0);
  }
  await expect(accountBalance(page)).toHaveText("$975.00");
});

test("a bank balance that doesn't match finishes with an adjustment from Ready to Assign", async ({
  page,
  budgets,
}) => {
  const budget = await budgets.create({
    purchase: { payee: "Corner market", amount: 2_500 },
  });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  await expect(readyToAssign(page)).toContainText("$700.00");
  await openRegister(page, budget.account);

  await page.getByRole("button", { name: "Reconcile", exact: true }).click();
  const flow = page.getByRole("dialog", {
    name: `Reconcile ${budget.account}`,
  });
  await flow.getByRole("button", { name: "No, enter bank balance" }).click();
  await flow.getByLabel("Current balance at your bank").fill("970.00");
  await flow.getByRole("button", { name: "Next", exact: true }).click();
  await expect(flow).toContainText("Off by -$5.00.");
  await flow
    .getByRole("button", { name: "Create adjustment & finish" })
    .click();
  await expect(flow).toHaveCount(0);
  await saved(page);

  await reloadBudget(page, budget);
  await expect(readyToAssign(page)).toContainText("$695.00");
  await openRegister(page, budget.account);
  const adjustment = transactionRow(page, "Reconciliation balance adjustment");
  await expect(adjustment).toContainText("$5.00");
  await expect(adjustment.getByLabel("Reconciled")).toBeVisible();
  await expect(
    transactionRow(page, "Corner market").getByLabel("Reconciled"),
  ).toBeVisible();
  await expect(accountBalance(page)).toHaveText("$970.00");
});
