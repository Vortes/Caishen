import { screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Command } from "~/domain/engine";
import { renderShell } from "./shell-harness";

const card: Command = {
  type: "account.add",
  id: "card",
  accountId: "card",
  name: "Chase Sapphire",
  kind: "credit",
  date: "2026-10-01",
  openingBalance: -552_290,
};

const reserve: Command = {
  type: "assign",
  id: "reserve",
  categoryId: "card:card",
  month: "2026-10",
  amount: 11_042,
};

test("a funding target shows progress on a spending row but not a card payment", async () => {
  const target: Command = {
    type: "target.set",
    id: "target",
    categoryId: "card:card",
    target: {
      cadence: "card-monthly",
      behavior: "contribution",
      amount: 11_042,
      startMonth: "2026-10",
      snoozedMonths: [],
    },
  };
  await renderShell({ seedCommands: [card, reserve, target] });
  const spending = await screen.findByRole("button", { name: /^Gifts/ });
  expect(within(spending).getByRole("img", { name: "Funded" })).toBeTruthy();
  const payment = screen.getByRole("button", {
    name: /^Chase Sapphire payment/,
  });
  expect(within(payment).queryAllByRole("img")).toEqual([]);
});

test("the Underfunded view includes a card whose reserve is short of its balance", async () => {
  const shell = await renderShell({ seedCommands: [card, reserve] });
  const views = screen.getByRole("group", { name: "Plan views" });
  expect(screen.getByRole("button", { name: /^Gifts/ })).toBeTruthy();
  await shell.user.click(
    within(views).getByRole("button", { name: /^Underfunded/ }),
  );
  const payment = screen.getByRole("button", {
    name: /^Chase Sapphire payment/,
  });
  expect(screen.queryByRole("button", { name: /^Gifts/ })).toBeNull();
  // The shortfall drives the filter, but the row only shows the reserve.
  expect(payment.textContent).not.toContain("$5,412.48");
  expect(within(payment).queryAllByRole("img")).toEqual([]);
});
