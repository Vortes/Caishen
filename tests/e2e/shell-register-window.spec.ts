import { expect, test } from "./shell-fixture";
import { transactionRow, transactions } from "./shell-controls";

// Past 200 rows a register keeps only the rows near the viewport in the page.
const shops = Array.from({ length: 220 }, (_, index) => {
  const number = String(index + 1).padStart(3, "0");
  return {
    transactionId: `shop-${number}`,
    payee: `Shop ${number}`,
    amount: 100 + index,
  };
});

test("a long register keeps only the rows near the viewport in the page, and scrolling, the arrow keys, and a jump reach the rest", async ({
  page,
  budgets,
}) => {
  // The fixture saves each purchase as its own command.
  test.setTimeout(300_000);
  const budget = await budgets.open(page, { purchases: shops });
  await page.goto(`/app/accounts?month=${budget.month}`);
  const panel = page.locator("#app-content");

  const newest = transactionRow(page, "Shop 220");
  await expect(newest).toBeInViewport();
  expect(await transactions(page).count()).toBeLessThan(80);
  await expect(transactionRow(page, "Shop 001")).toHaveCount(0);

  await panel.evaluate((element) =>
    element.scrollTo({ top: element.scrollHeight }),
  );
  await expect(transactionRow(page, "Shop 001")).toBeInViewport();
  await expect(newest).toHaveCount(0);
  expect(await transactions(page).count()).toBeLessThan(80);

  await panel.evaluate((element) => element.scrollTo({ top: 0 }));
  await newest.click();
  // An arrow toward the selected row must still move focus.
  await transactionRow(page, "Shop 219").focus();
  await page.keyboard.press("ArrowUp");
  await expect(newest).toBeFocused();
  for (let step = 0; step < 40; step++) await page.keyboard.press("ArrowDown");
  const walked = transactionRow(page, "Shop 180");
  await expect(walked).toHaveAttribute("aria-current", "true");
  await expect(walked).toBeFocused();
  await expect(walked).toBeInViewport();

  await page.goto(`/app/accounts?month=${budget.month}&transaction=shop-001`);
  const jumped = transactionRow(page, "Shop 001");
  await expect(jumped).toHaveAttribute("aria-current", "true");
  await expect(jumped).toBeFocused();
  await expect(jumped).toBeInViewport();
});
