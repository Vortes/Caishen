import { budgetApi, expect, test } from "./shell-fixture";
import {
  reloadBudget,
  available,
  editAssigned,
  notifications,
  readyToAssign,
  saved,
} from "./shell-controls";

// Undo covers what this browser load changed (ADR 0006); a reload starts
// a fresh history and keeps what was saved.
test("a change can be undone and redone during the visit that made it", async ({
  page,
  budget,
  baseURL,
}) => {
  await expect(available(page, budget.category)).toHaveText("$200.00");
  const input = await editAssigned(page, "Gifts");
  await input.fill("150");
  await input.press("Enter");
  await expect(available(page, "Gifts")).toHaveText("$150.00");
  await saved(page);

  // Read the server's balance without resetting this visit's undo history.
  const api = budgetApi(page.context().request, baseURL!);
  const savedGifts = async () => {
    const { view } = await api.budget.state.query({ month: budget.month });
    return view?.categories.find((category) => category.id === "gifts")
      ?.available;
  };
  await expect.poll(savedGifts).toBe(15_000);
  await page.locator("#app-content").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(available(page, "Gifts")).toHaveText("$100.00");
  await expect(readyToAssign(page)).toHaveText("$700.00");
  await expect(notifications(page)).toBeEmpty();

  await expect.poll(savedGifts).toBe(10_000);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(available(page, "Gifts")).toHaveText("$150.00");
  await expect(notifications(page)).toBeEmpty();

  await expect.poll(savedGifts).toBe(15_000);
  await reloadBudget(page, budget);
  await expect(available(page, "Gifts")).toHaveText("$150.00");
  await expect(readyToAssign(page)).toHaveText("$650.00");
  await page.locator("#app-content").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(available(page, "Gifts")).toHaveText("$150.00");
  await expect(available(page, budget.category)).toHaveText("$200.00");
});
