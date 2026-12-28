import { expect, test } from "./shell-fixture";
import {
  reloadBudget,
  accountBalance,
  available,
  fillPurchase,
  openRegister,
  saved,
  transactionRow,
  entries,
} from "./shell-controls";

test("retrying a purchase whose committed response was lost has exactly one financial effect", async ({
  page,
  budget,
}) => {
  await openRegister(page, budget.account);
  const form = await fillPurchase(page, budget, "Uncertain market", "12.50");
  const commandIds: string[] = [];
  let droppedCommittedResponse = false;
  await page.route(/\/api\/trpc\/budget\.execute(?:\?|$)/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const input = route.request().postDataJSON() as {
      json: { command: { id: string } };
    };
    expect(input.json.command.id).toEqual(expect.any(String));
    commandIds.push(input.json.command.id);
    if (commandIds.length !== 1) return route.continue();

    // Let the server commit, then lose its answer. No synthetic budget
    // response is ever delivered; the retry and all reads reach the real
    // server.
    const response = await route.fetch({ maxRetries: 0 });
    try {
      expect(response.ok()).toBe(true);
      expect(await response.json()).toMatchObject({
        result: { data: { json: { revision: expect.any(Number) } } },
      });
      await route.abort("connectionreset");
      droppedCommittedResponse = true;
    } finally {
      await response.dispose();
    }
  });

  // The editor closes as the purchase shows; the browser retries the lost
  // answer with the same operation on its own.
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(transactionRow(page, "Uncertain market")).toContainText(
    "$12.50",
  );
  await saved(page);
  expect(droppedCommittedResponse).toBe(true);
  expect(commandIds.length).toBeGreaterThan(1);
  expect(new Set(commandIds).size).toBe(1);

  await reloadBudget(page, budget);
  await expect(available(page, budget.category)).toHaveText("$187.50");
  await openRegister(page, budget.account);
  await expect(entries(page)).toHaveCount(1);
  await expect(transactionRow(page, "Uncertain market")).toContainText(
    "$12.50",
  );
  await expect(accountBalance(page)).toHaveText("$987.50");
});
