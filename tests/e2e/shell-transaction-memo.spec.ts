import type { Page } from "@playwright/test";
import {
  addJordanChecking,
  asPartner,
  connectPartner,
  sharePurchase,
} from "./partner-household";
import { expect, shellPath, test } from "./shell-fixture";
import { entries, openRegister, saved, transactionRow } from "./shell-controls";

const editor = (page: Page) =>
  page.getByRole("form", { name: "Edit transaction", exact: true });

async function openTransaction(page: Page, payee: string) {
  await transactionRow(page, payee).getByText(payee).click();
  await page.keyboard.press("e");
  await expect(editor(page)).toBeVisible();
  return editor(page);
}

test("a memo saves with its purchase, shows in its row, and search finds it", async ({
  page,
  budgets,
}) => {
  const budget = await budgets.create({
    purchase: { payee: "Corner Grocer", amount: 4_210 },
  });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  await openRegister(page, budget.account);

  const form = await openTransaction(page, "Corner Grocer");
  await form
    .getByRole("textbox", { name: "Memo", exact: true })
    .fill("Snacks for Maya’s birthday");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toHaveCount(0);
  await saved(page);
  await expect(transactionRow(page, "Corner Grocer")).toContainText(
    "Snacks for Maya’s birthday",
  );

  await page.reload();
  await openRegister(page, budget.account);
  await page
    .getByRole("searchbox", { name: `Search ${budget.account}`, exact: true })
    .fill("maya");
  await expect(entries(page)).toHaveCount(1);
  await expect(transactionRow(page, "Corner Grocer")).toContainText(
    "Snacks for Maya’s birthday",
  );
  await expect(transactionRow(page, "Starting Balance")).toHaveCount(0);
});

test("one click outside an open transaction leaves it, unless it has changes", async ({
  page,
  budgets,
}) => {
  const budget = await budgets.create({
    purchase: { payee: "Corner Grocer", amount: 4_210 },
  });
  await page.goto(shellPath);
  await budgets.signIn(page, budget);
  await openRegister(page, budget.account);
  const startingBalance = transactionRow(page, "Starting Balance");

  await openTransaction(page, "Corner Grocer");
  await startingBalance.getByText("Starting Balance").click();
  await expect(editor(page)).toHaveCount(0);
  await expect(startingBalance).toHaveAttribute("aria-current", "true");

  const form = await openTransaction(page, "Corner Grocer");
  const memo = form.getByRole("textbox", { name: "Memo", exact: true });
  await memo.fill("Snacks");
  await startingBalance.getByText("Starting Balance").click();
  await expect(
    form.getByText("Save or cancel this transaction first."),
  ).toBeVisible();
  await expect(memo).toHaveValue("Snacks");
  await expect(startingBalance).not.toHaveAttribute("aria-current", "true");
});

// Wide enough for the Memo column.
const memoViewport = { width: 1440, height: 1000 };

test("a shared purchase's memo is the partners' to edit, and both see it", async ({
  page,
  browser,
  budget,
  budgets,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const jordan = await connectPartner({
    page,
    browser,
    baseURL,
    budgets,
    partnerName: "Jordan",
  });

  // Jordan pays for parking that's all yours, with a note on it.
  await asPartner(
    browser,
    baseURL,
    jordan.email,
    async (partner) => {
      await addJordanChecking(partner);
      await sharePurchase(
        partner,
        budget.date,
        "Platinum Parking",
        "71",
        "Garage on 5th",
      );
    },
    memoViewport,
  );

  // You see Jordan's note in their ledger, and add to it.
  await page.goto(shellPath);
  await page
    .getByRole("navigation", { name: "Budget navigation" })
    .getByRole("link", { name: /^Jordan/ })
    .click();
  const entry = page
    .getByRole("group", { name: "Jordan ledger", exact: true })
    .getByRole("button", { name: /Platinum Parking/ });
  await expect(entry).toContainText("Garage on 5th");
  // The first click selects the entry; the second opens it.
  await entry.getByText("Platinum Parking").click();
  await entry.getByText("Platinum Parking").click();
  const form = page.getByRole("form", {
    name: "Edit shared entry",
    exact: true,
  });
  const memo = form.getByRole("textbox", { name: "Memo", exact: true });
  await expect(memo).toHaveValue("Garage on 5th");
  await memo.fill("Garage on 5th, two hours");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByText("Saved the memo on Platinum Parking. Jordan sees it too."),
  ).toBeVisible();
  await expect(entry).toContainText("Garage on 5th, two hours");

  await asPartner(
    browser,
    baseURL,
    jordan.email,
    async (partner) => {
      await openRegister(partner, "Jordan checking");
      await expect(transactionRow(partner, "Platinum Parking")).toContainText(
        "Garage on 5th, two hours",
      );
    },
    memoViewport,
  );
});
