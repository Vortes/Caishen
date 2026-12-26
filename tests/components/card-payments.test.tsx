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

test("spending categories keep their funding progress graphic", async () => {
  await renderShell({ seedCommands: [card, reserve] });
  const row = await screen.findByRole("button", { name: /^Gifts/ });
  expect(within(row).queryByRole("img", { name: "Funded" })).not.toBeNull();
});

test("the Underfunded view includes a card whose reserve is short of its balance", async () => {
  const shell = await renderShell({ seedCommands: [card, reserve] });
  const views = screen.getByRole("group", { name: "Plan views" });
  await shell.user.click(
    within(views).getByRole("button", { name: /^Underfunded/ }),
  );
  expect(
    screen.queryByRole("button", { name: /^Chase Sapphire payment/ }),
  ).not.toBeNull();
});
