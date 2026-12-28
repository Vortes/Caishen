import { calendarAt } from "./calendar";
import { connectPartner } from "./partner-household";
import { fillPurchase, openRegister, saved } from "./shell-controls";
import { expect, shellPath, test } from "./shell-fixture";

test("partner transactions keep their month and order while searching and filtering by who owes whom", async ({
  page,
  budgets,
}) => {
  const previous = new Date(`${calendarAt(new Date()).date}T12:00:00Z`);
  previous.setUTCDate(0);
  const budget = await budgets.open(page, {
    startMonth: calendarAt(previous).month,
  });
  await connectPartner({ page, budgets, partnerFirstName: "Jordan" });
  await page.goto(shellPath);
  await openRegister(page, budget.account);
  const purchase = async (date: string, payee: string) => {
    const form = await fillPurchase(page, { ...budget, date }, payee, "30");
    await form.getByRole("button", { name: /^Share/ }).click();
    await page
      .getByRole("button", { name: "Share half with Jordan", exact: true })
      .click();
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await saved(page);
  };
  await purchase(previous.toISOString().slice(0, 10), "Corner Market");
  await purchase(budget.date, "Farmers Market");
  await purchase(budget.date, "Pharmacy");
  await openRegister(page, "Jordan");

  const ledger = page.getByRole("group", { name: "Jordan ledger" });
  const rows = ledger.getByRole("button", { name: /Market|Pharmacy/ });
  const choose = async (name: string) => {
    await page
      .getByRole("button", { name: /Newest first|Oldest first/ })
      .click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
  };
  await expect(rows.last()).toContainText("Corner Market");
  await choose("Oldest first");
  await expect(rows.first()).toContainText("Corner Market");

  const month = new Date(`${budget.date}T12:00:00Z`).toLocaleDateString(
    "en-US",
    {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    },
  );
  // Two $15 shares this month, one more in the previous month.
  const amounts = page.getByRole("definition");
  await choose(month);
  await expect(amounts).toHaveText(["$30.00"]);
  await expect(rows).toHaveCount(2);
  await expect(ledger.getByText("Corner Market")).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Search Jordan" }).fill("market");
  await expect(rows).toHaveText([/Farmers Market/]);
  await expect(amounts).toHaveText(["$30.00"]);
  await page.getByRole("button", { name: "Owed by you" }).click();
  await expect(
    page.getByText(`No matching entries in ${month}.`),
  ).toBeVisible();
  await page.getByRole("button", { name: "Owed to you" }).click();
  await expect(rows).toHaveText([/Farmers Market/]);
  await choose("All months");
  await expect(amounts.first()).toHaveText("$45.00");
  await expect(rows).toHaveText([/Corner Market/, /Farmers Market/]);
});
