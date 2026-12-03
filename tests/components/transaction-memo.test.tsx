import { screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { Command } from "~/domain/engine";
import { findToast, renderShell, transactionRow } from "./shell-harness";

const purchase = (id: string, payee: string, memo?: string): Command => ({
  type: "transaction.upsert",
  id,
  transactionId: id,
  accountId: "checking",
  date: "2026-10-04",
  payee,
  amount: -4_210,
  categoryId: "gifts",
  memo,
});

async function showChecking(seedCommands: Command[]) {
  const shell = await renderShell({ seedCommands });
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  return shell;
}

// The first click selects the row; the second opens it.
async function open(shell: Awaited<ReturnType<typeof showChecking>>) {
  const payee = within(transactionRow("Corner Grocer")).getByText(
    "Corner Grocer",
  );
  await shell.user.click(payee);
  await shell.user.click(payee);
  return within(screen.getByRole("form", { name: "Edit transaction" }));
}

const editor = () => screen.queryByRole("form", { name: "Edit transaction" });

test("a memo saves with its transaction, shows in its row, and finds it in search", async () => {
  const shell = await showChecking([
    purchase("grocer", "Corner Grocer"),
    purchase("bakery", "Bakery"),
  ]);
  const form = await open(shell);
  await shell.user.type(
    form.getByRole("textbox", { name: "Memo" }),
    "Snacks for Maya’s birthday",
  );
  await shell.user.click(form.getByRole("button", { name: "Save" }));
  await findToast("Saved Corner Grocer");
  expect(
    within(transactionRow("Corner Grocer")).getByText(
      "Snacks for Maya’s birthday",
    ),
  ).toBeTruthy();

  await shell.reload();
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  await shell.user.type(
    screen.getByRole("searchbox", { name: "Search Checking" }),
    "maya",
  );
  expect(transactionRow("Corner Grocer")).toBeTruthy();
  expect(screen.queryByText("Bakery")).toBeNull();
});

test("emptying a memo clears it", async () => {
  const shell = await showChecking([
    purchase("grocer", "Corner Grocer", "Snacks"),
  ]);
  const form = await open(shell);
  const memo = form.getByRole("textbox", { name: "Memo" });
  expect(memo).toHaveProperty("value", "Snacks");
  await shell.user.clear(memo);
  await shell.user.click(form.getByRole("button", { name: "Save" }));
  await findToast("Saved Corner Grocer");
  expect(
    within(transactionRow("Corner Grocer")).queryByText("Snacks"),
  ).toBeNull();
});

test("one click outside an open transaction closes it and lands where it was clicked", async () => {
  const shell = await showChecking([
    purchase("grocer", "Corner Grocer"),
    purchase("bakery", "Bakery"),
  ]);
  await open(shell);
  await shell.user.click(within(transactionRow("Bakery")).getByText("Bakery"));
  expect(editor()).toBeNull();
  expect(transactionRow("Bakery").getAttribute("aria-current")).toBe("true");
});

test("a click outside a changed transaction keeps it open and does nothing else", async () => {
  const shell = await showChecking([
    purchase("grocer", "Corner Grocer"),
    purchase("bakery", "Bakery"),
  ]);
  const form = await open(shell);
  await shell.user.type(form.getByRole("textbox", { name: "Memo" }), "Snacks");
  await shell.user.click(within(transactionRow("Bakery")).getByText("Bakery"));
  expect(editor()).toBeTruthy();
  expect(form.getByText("Save or cancel this transaction first.")).toBeTruthy();
  expect(transactionRow("Bakery").getAttribute("aria-current")).toBeNull();
  expect(form.getByRole("textbox", { name: "Memo" })).toHaveProperty(
    "value",
    "Snacks",
  );
});

test("one click outside leaves a transaction even with its list open", async () => {
  const shell = await showChecking([
    purchase("grocer", "Corner Grocer"),
    purchase("bakery", "Bakery"),
  ]);
  const form = await open(shell);
  await shell.user.click(form.getByRole("combobox", { name: "Category" }));
  expect(screen.getByRole("listbox")).toBeTruthy();

  await shell.user.click(within(transactionRow("Bakery")).getByText("Bakery"));
  expect(editor()).toBeNull();
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(transactionRow("Bakery").getAttribute("aria-current")).toBe("true");
});
