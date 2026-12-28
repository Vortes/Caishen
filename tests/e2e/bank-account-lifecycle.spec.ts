import { connectBank } from "./bank-link-fixture";
import {
  manageAccount,
  openInactiveAccount,
  openRegister,
  reloadBudget,
  saved,
  transactionRow,
} from "./shell-controls";
import { expect, shellPath, test } from "./shell-fixture";

test("excluding one linked account leaves the other account at the same bank syncing", async ({
  page,
  budgets,
  baseURL,
}) => {
  const budget = await budgets.create();
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const account = "Everyday checking";
  const card = "Everyday rewards";
  const bank = await connectBank(page, baseURL!, {
    account,
    card,
    transactions: [{ date, amount: 14, name: "Bakery", card: true }],
    balances: { checking: 1000, card: 1000 },
    updates: [
      {
        transactions: [
          { date, amount: 23, name: "Bookstore" },
          { date, amount: 19, name: "Florist", card: true },
        ],
        balances: { checking: 977, card: 1019 },
      },
    ],
  });
  await bank.sync();
  await page.reload();
  await openRegister(page, card);
  await expect(transactionRow(page, "Bakery")).toBeVisible();
  const dialog = await manageAccount(page, account, "Exclude from budget");
  await dialog.getByRole("button", { name: "Exclude account" }).click();
  await saved(page);
  await bank.sync();
  await reloadBudget(page, budget);
  await openRegister(page, card);
  await expect(transactionRow(page, "Florist")).toBeVisible();
  await openInactiveAccount(page, account);
  await expect(transactionRow(page, "Starting Balance")).toHaveCount(1);
  await expect(transactionRow(page, "Bookstore")).toHaveCount(0);
});
