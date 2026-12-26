import { bankDate } from "./calendar";
import type { Page } from "@playwright/test";
import { connectBank } from "./bank-link-fixture";
import { expect, test } from "./shell-fixture";
import {
  notifications,
  openRegister,
  saved,
  savePersonalCategory,
  transactionRow,
} from "./shell-controls";

const account = "Card checking";
const order = (page: Page, amount: string) =>
  transactionRow(page, "Amazon", amount);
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
  budget,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const date = bankDate();
  const bank = await connectBank(page, baseURL!, {
    account,
    transactions: [
      { date, amount: 20, name: "Amazon" },
      { date, amount: 50.01, name: "Amazon" },
    ],
    balances: { checking: 929.99 },
    updates: [
      {
        transactions: [{ date, amount: 34.09, name: "Amazon" }],
        balances: { checking: 895.9 },
      },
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
    picker.getByRole("rowheader", { name: "New person “Mom”", exact: true }),
  ).toBeVisible();
  await picker
    .getByRole("button", { name: "Share half with Mom", exact: true })
    .click();
  await savePersonalCategory(page, budget.category);
  await expect(momsShare(page, "$20.00", "$10.00")).toBeVisible();
  await saved(page);

  // The $50.01 order, still waiting, takes Groceries and Mom's half from
  // what Amazon was last time. Approving it books $25.00 to Mom.
  const approveOrder = async (
    amount: string,
    share: string,
    confirmation: string,
  ) => {
    await expect(order(page, amount)).toContainText(budget.category);
    await line(page, amount)
      .getByRole("checkbox", { name: "Select Amazon", exact: true })
      .check();
    await page
      .getByRole("toolbar", { name: "Selected transactions" })
      .getByRole("button", { name: "Approve (1)", exact: true })
      .click();
    await expect(momsShare(page, amount, share)).toBeVisible();
    await expect(
      notifications(page).getByText(confirmation, { exact: true }),
    ).toBeVisible();
  };
  await approveOrder("$50.01", "$25.00", "Approved Amazon");

  await page.reload();
  await openRegister(page, account);
  await expect(momsShare(page, "$20.00", "$10.00")).toBeVisible();
  await expect(momsShare(page, "$50.01", "$25.00")).toBeVisible();

  // This order arrives only after the earlier purchases have been saved.
  await bank.sync();
  await page.reload();
  await openRegister(page, account);
  await expect(momsShare(page, "$34.09", "$17.04")).toBeVisible();
  await approveOrder("$34.09", "$17.04", "Marked 1 transaction reviewed");
  await page.reload();
  await openRegister(page, account);
  await expect(momsShare(page, "$34.09", "$17.04")).toBeVisible();
});
