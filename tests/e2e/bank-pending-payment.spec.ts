import { bankDate } from "./calendar";
import type { Page } from "@playwright/test";
import { connectBank } from "./bank-link-fixture";
import { expect, test } from "./shell-fixture";
import {
  accountBalance,
  entries,
  notifications,
  openRegister,
  saved,
  transactionRow,
} from "./shell-controls";

const account = "Payment checking";
const payment = "Payment to Travel card";
const debit = /^ORIG CO NAME:CHASE CREDIT CARD/;
const actions = (page: Page) =>
  page.getByRole("toolbar", { name: "Selected transactions" });
// Checks a payment's row: its checkbox sits beside the row, not in it.
const select = (page: Page, amount: string) =>
  transactionRow(page, payment, amount)
    .locator("xpath=..")
    .getByRole("checkbox", { name: `Select ${payment}`, exact: true })
    .check();

test("a card payment whose checking debit is still pending is one row until the bank posts it, unless it is unmatched", async ({
  page,
  baseURL,
  budgets,
}) => {
  test.setTimeout(180_000);
  await budgets.open(page);
  const date = bankDate();
  const received = { date, name: "AUTOMATIC PAYMENT - THANK", card: true };
  const pending = {
    date,
    name: "ORIG CO NAME:CHASE CREDIT CARD ENTRY DESCR:AUTOPAY",
    pending: true,
  };
  const posted = { date, name: "CHASE CREDIT CARD AUTOPAY" };
  const bank = await connectBank(page, baseURL!, {
    account,
    card: "Travel card",
    // An earlier payment shows where this card's payments come from.
    transactions: [
      { ...posted, amount: 50 },
      { ...received, amount: -50 },
    ],
    balances: { checking: 950, card: 950 },
    updates: [
      // The card has two payments its bank's checking still shows pending.
      {
        balances: { checking: 950, available: 688.35, card: 688.35 },
        transactions: [
          { ...received, amount: -186.4 },
          { ...received, amount: -75.25 },
          { ...pending, amount: 186.4, id: "pending-large" },
          { ...pending, amount: 75.25, id: "pending-small" },
        ],
      },
      {
        balances: { checking: 688.35, card: 688.35 },
        transactions: [
          { ...posted, amount: 186.4, posts: "pending-large" },
          { ...posted, amount: 75.25, posts: "pending-small" },
        ],
      },
    ],
  });
  await bank.sync();
  await page.reload();
  await openRegister(page, account);
  await select(page, "$50.00");
  await actions(page)
    .getByRole("button", { name: "Approve (1)", exact: true })
    .click();
  await saved(page);

  await bank.sync();
  await page.reload();
  await openRegister(page, account);
  // Each pending debit shows on its payment's row and nowhere else.
  for (const amount of ["$186.40", "$75.25"]) {
    await expect(transactionRow(page, payment, amount)).toHaveCount(1);
    await expect(
      transactionRow(page, payment, amount).getByLabel("Pending", {
        exact: true,
      }),
    ).toBeAttached();
  }
  await expect(transactionRow(page, debit)).toHaveCount(0);
  await expect(entries(page)).toHaveCount(3);
  await expect(accountBalance(page)).toHaveText("$688.35");

  // The smaller debit was something else: it becomes a transaction of its
  // own, and its payment goes back to waiting for one.
  await select(page, "$75.25");
  await actions(page)
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /^Unmatch/ }).click();
  await expect(
    notifications(page).getByText("Unmatched 1 transaction", { exact: true }),
  ).toBeVisible();
  await expect(transactionRow(page, debit, "$75.25")).toHaveCount(1);
  await expect(
    transactionRow(page, payment, "$75.25").getByLabel("Uncleared", {
      exact: true,
    }),
  ).toBeAttached();
  await expect(accountBalance(page)).toHaveText("$613.10");

  // The bank posts both debits. The matched one clears its payment; the
  // unmatched one stays its own transaction, under the name the bank posted
  // it with, and its payment keeps waiting.
  await bank.sync();
  await page.reload();
  await openRegister(page, account);
  await expect(
    transactionRow(page, payment, "$186.40").getByLabel("Cleared", {
      exact: true,
    }),
  ).toBeAttached();
  await expect(
    transactionRow(page, posted.name, "$75.25").getByLabel("Cleared", {
      exact: true,
    }),
  ).toBeAttached();
  await expect(
    transactionRow(page, payment, "$75.25").getByLabel("Uncleared", {
      exact: true,
    }),
  ).toBeAttached();
  await expect(entries(page)).toHaveCount(4);
  await expect(accountBalance(page)).toHaveText("$613.10");
});
