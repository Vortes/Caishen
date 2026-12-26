import {
  addJordanChecking,
  asPartner,
  connectPartner,
  sharePurchase,
} from "./partner-household";
import { expect, shellPath, test } from "./shell-fixture";
import { editAssigned, saved } from "./shell-controls";

test("what's still to fund for your partner is set aside by categorizing their purchases and assigning the rest", async ({
  page,
  browser,
  budgets,
  baseURL,
}) => {
  test.setTimeout(180_000);
  // $1,000.00 in checking, $200.00 in Groceries, and Parking to fill.
  const budget = await budgets.create({ categories: ["Parking"] });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  const identity = await connectPartner({
    page,
    browser,
    baseURL,
    budgets,
    partnerName: "Jordan",
  });

  await asPartner(browser, baseURL, identity.email, async (partner) => {
    await addJordanChecking(partner);
    await sharePurchase(partner, budget.date, "Platinum Parking", "71");
    await sharePurchase(partner, budget.date, "Trader Joe’s", "33.42");
  });

  await page.goto(shellPath);
  await expect(
    page.getByRole("heading", { name: "Plan", exact: true }),
  ).toBeVisible();
  const parking = await editAssigned(page, "Parking");
  await parking.fill("51");
  await parking.press("Enter");
  await saved(page);

  await page.getByRole("checkbox", { name: "Select Jordan" }).click();
  const details = page.getByRole("complementary", {
    name: "Details",
    exact: true,
  });
  const purchase = (payee: string) =>
    details
      .getByRole("list", { name: "Your part of Jordan’s purchases" })
      .getByRole("listitem")
      .filter({ hasText: payee });
  const choose = async (payee: string, category: string) => {
    await purchase(payee)
      .getByRole("combobox", { name: `Category for ${payee}` })
      .click();
    await page
      .getByRole("option", { name: new RegExp(`^${category}`) })
      .click();
    await saved(page);
  };
  const row = page.getByRole("button", { name: /^Jordan/ }).first();

  // Parking holds $51.00 of your $71.00, so $20.00 of it is short.
  await choose("Platinum Parking", "Parking");
  await expect(purchase("Platinum Parking")).toContainText("$20.00 short");
  await expect(
    details.getByText("$53.42 more needed to pay Jordan"),
  ).toBeVisible();
  await expect(row).toContainText("$53.42 more needed");

  await choose("Trader Joe’s", "Groceries");
  await expect(purchase("Trader Joe’s")).toContainText("Set aside");
  await expect(
    details.getByText("$20.00 more needed to pay Jordan"),
  ).toBeVisible();

  await details.getByRole("button", { name: "Assign $20.00" }).click();
  await saved(page);
  await expect(
    details.getByText("Everything you owe Jordan is set aside"),
  ).toBeVisible();
  await expect(details.getByText("$104.42 of $104.42 set aside")).toBeVisible();
  await expect(row.getByRole("img", { name: "Funded" })).toBeVisible();
});
