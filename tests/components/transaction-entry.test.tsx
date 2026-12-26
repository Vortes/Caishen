import { screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { SyncError } from "~/components/sync/transport";
import { execute, personAccountId } from "~/domain/engine";
import { withPeople } from "~/domain/people";
import {
  deferred,
  findToast,
  openPurchase,
  openTransaction,
  renderShell,
  sent,
  budgetFixture,
  withMom,
  transactionRow,
  waitForSaves,
} from "./shell-harness";

test("a save closes the editor at once, and a draft the server refuses comes back", async () => {
  const gate = deferred();
  const shell = await renderShell({
    execute: async (input, server) => {
      await gate.promise;
      throw new SyncError(
        "rejected",
        "This account was closed on another device.",
        server.revision,
      );
    },
  });
  const form = await openPurchase(shell.user);
  await shell.user.click(within(form).getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("form", { name: "New transaction" })).toBeNull();
  expect(screen.getByText("Market")).toBeTruthy();
  gate.resolve();

  await findToast("This account was closed on another device.");
  const restored = await screen.findByRole("form", {
    name: "New transaction",
  });
  expect(
    within(restored).getByText(
      "Not saved. Your changes are still here, so you can try again.",
    ),
  ).toBeTruthy();
  expect(
    within(restored).getByLabelText("Payee", { exact: true }),
  ).toHaveProperty("value", "Market");
  expect(
    within(restored).getByLabelText("Outflow", { exact: true }),
  ).toHaveProperty("value", "12.50");
  expect(shell.execute).toHaveBeenCalledTimes(1);
});

test("a dirty transaction holds shell navigation until canceled; a pristine editor can leave", async () => {
  const shell = await renderShell();
  const form = await openPurchase(shell.user);
  await shell.user.click(screen.getByRole("link", { name: "Plan" }));
  expect(screen.getByRole("heading", { name: "Checking" })).toBeTruthy();
  expect(
    within(form).getByText("Save or cancel this transaction first."),
  ).toBeTruthy();
  expect(within(form).getByLabelText("Payee", { exact: true })).toHaveProperty(
    "value",
    "Market",
  );
  expect(shell.execute).not.toHaveBeenCalled();
  await shell.user.click(within(form).getByRole("button", { name: "Cancel" }));
  await shell.user.click(
    screen.getByRole("button", { name: "Add transaction" }),
  );
  await shell.user.keyboard("{Escape}");
  await shell.user.click(screen.getByRole("link", { name: "Plan" }));
  expect(screen.getByRole("heading", { name: "Plan" })).toBeTruthy();
  expect(screen.queryByRole("form", { name: "New transaction" })).toBeNull();
  expect(shell.execute).not.toHaveBeenCalled();
});

test("choosing a person under People categorizes the whole purchase and survives reload", async () => {
  const shell = await renderShell({
    book: budgetFixture(),
  });
  const form = await openTransaction(shell.user);
  await shell.user.type(
    within(form).getByLabelText("Payee", { exact: true }),
    "Noodles Plus",
  );
  await shell.user.type(
    within(form).getByLabelText("Outflow", { exact: true }),
    "11.54",
  );
  await shell.user.click(
    within(form).getByRole("combobox", { name: "Category" }),
  );
  await shell.user.click(screen.getByRole("option", { name: "New person…" }));
  await shell.user.type(screen.getByLabelText("New person"), "Mom");
  await shell.user.click(screen.getByRole("button", { name: "Add" }));
  expect(
    within(form).getByRole("combobox", { name: "Category" }),
  ).toHaveProperty("value", "Mom");
  await shell.user.click(within(form).getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("form", { name: "New transaction" })).toBeNull();
  expect(
    within(transactionRow("Noodles Plus")).queryByText("Needs category"),
  ).toBeNull();
  await shell.reload();
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  expect(within(transactionRow("Noodles Plus")).getByText("Mom")).toBeTruthy();
});

test("a person picked before the amount keeps the full share as the amount changes", async () => {
  const shell = await renderShell({
    book: budgetFixture(),
  });
  const form = await openTransaction(shell.user);
  await shell.user.type(
    within(form).getByLabelText("Payee", { exact: true }),
    "Noodles Plus",
  );
  await shell.user.click(
    within(form).getByRole("combobox", { name: "Category" }),
  );
  await shell.user.click(screen.getByRole("option", { name: "New person…" }));
  await shell.user.type(screen.getByLabelText("New person"), "Mom");
  await shell.user.click(screen.getByRole("button", { name: "Add" }));
  await shell.user.type(
    within(form).getByLabelText("Outflow", { exact: true }),
    "11.54",
  );
  expect(
    within(form).getByRole("combobox", { name: "Category" }),
  ).toHaveProperty("value", "Mom");
  await shell.user.clear(
    within(form).getByLabelText("Outflow", { exact: true }),
  );
  await shell.user.type(
    within(form).getByLabelText("Outflow", { exact: true }),
    "20.00",
  );
  expect(
    within(form).getByRole("button", { name: /^Share / }).textContent,
  ).toContain("$20.00");
  await shell.user.click(within(form).getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("form", { name: "New transaction" })).toBeNull();
  await waitForSaves();
  await shell.reload();
  await shell.user.click(screen.getByRole("link", { name: /^Mom/ }));
  expect(screen.getByRole("heading", { name: "Mom" })).toBeTruthy();
  const owed = within(
    within(screen.getByRole("group", { name: "Mom ledger" })).getByRole(
      "button",
      { name: /Noodles Plus/ },
    ),
  );
  expect(owed.getByLabelText("$20.00 more owed to you")).toBeTruthy();
});

test("a half share stays half as the amount is retyped", async () => {
  const shell = await renderShell({ book: withMom() });
  const form = await openTransaction(shell.user);
  const outflow = within(form).getByLabelText("Outflow", { exact: true });
  const share = () =>
    within(form).getByRole("button", { name: /^Share / }).textContent;
  await shell.user.type(
    within(form).getByLabelText("Payee", { exact: true }),
    "Noodles Plus",
  );
  await shell.user.type(outflow, "20.00");
  await shell.user.click(within(form).getByRole("button", { name: /^Share / }));
  await shell.user.type(
    screen.getByRole("combobox", { name: "Who is this for" }),
    "Mom",
  );
  await shell.user.click(
    screen.getByRole("button", { name: "Share half with Mom" }),
  );
  expect(share()).toContain("$10.00");

  await shell.user.clear(outflow);
  await shell.user.type(outflow, "30.01");
  expect(share()).toContain("$15.00");
  await shell.user.click(
    within(form).getByRole("combobox", { name: "Category" }),
  );
  await shell.user.click(screen.getByRole("option", { name: /Gifts/ }));
  await shell.user.click(within(form).getByRole("button", { name: "Save" }));
  await waitForSaves();
  expect(sent(shell.execute)).toMatchObject([
    {
      type: "transaction.upsert",
      accountId: "checking",
      amount: -3001,
      categoryId: "gifts",
      counterpartyShare: { accountId: personAccountId("mom"), amount: 1500 },
    },
  ]);
});

test.each([
  { original: -1, share: 0, outflow: "20.00", amount: -2000 },
  { original: -3000, share: 200, outflow: "20.00", amount: -2000 },
  { original: -3000, share: 200, outflow: "40.00", amount: -4000 },
])(
  "retyping the outflow as $outflow keeps the fixed share of $share cents and its category",
  async ({ original, share, outflow: next, amount }) => {
    const book = execute(withMom(), "owner", {
      type: "transaction.upsert",
      id: "purchase",
      transactionId: "purchase",
      accountId: "checking",
      date: "2026-10-05",
      amount: original,
      payee: "Noodles Plus",
      categoryId: "gifts",
      recordedAt: "2026-10-05T12:00:00Z",
      counterpartyShare: { accountId: personAccountId("mom"), amount: share },
    });
    const shell = await renderShell({ book });
    await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
    await shell.user.click(transactionRow("Noodles Plus"));
    await shell.user.keyboard("e");
    const form = within(screen.getByRole("form", { name: "Edit transaction" }));
    const outflow = form.getByLabelText("Outflow", { exact: true });
    await shell.user.clear(outflow);
    expect(form.getByRole("combobox", { name: "Category" })).toHaveProperty(
      "value",
      "Gifts",
    );
    await shell.user.type(outflow, next);
    await shell.user.click(form.getByRole("button", { name: "Save" }));
    await waitForSaves();
    expect(sent(shell.execute)).toMatchObject([
      {
        transactionId: "purchase",
        amount,
        categoryId: "gifts",
        counterpartyShare: { accountId: personAccountId("mom"), amount: share },
      },
    ]);
  },
);

test("a share typed before the amount fills the outflow with it", async () => {
  const shell = await renderShell({
    book: withPeople(budgetFixture()),
  });
  const form = await openTransaction(shell.user);
  await shell.user.click(within(form).getByRole("button", { name: /^Share / }));
  await shell.user.type(
    screen.getByRole("combobox", { name: "Who is this for" }),
    "Mom",
  );
  // With no amount yet there's no half or whole to share.
  for (const amount of ["half", "all of it"])
    expect(
      screen.queryByRole("button", { name: `Share ${amount} with Mom` }),
    ).toBeNull();
  await shell.user.click(
    screen.getByRole("button", { name: "Share a custom amount with Mom" }),
  );
  await shell.user.type(screen.getByLabelText("Mom’s share"), "120");
  await shell.user.click(
    screen.getByRole("button", { name: "Share with Mom" }),
  );
  expect(
    within(form).getByLabelText("Outflow", { exact: true }),
  ).toHaveProperty("value", "120.00");
  expect(
    within(form).getByRole("button", { name: /^Share / }).textContent,
  ).toContain("Mom");
});

test("a full share saves from the register and reducing it asks for a personal category", async () => {
  const book = execute(budgetFixture(), "owner", {
    type: "transaction.upsert",
    id: "noodles",
    transactionId: "noodles",
    accountId: "checking",
    date: "2026-10-05",
    amount: -1_154,
    payee: "Noodles Plus",
  });
  const shell = await renderShell({ book });
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  await shell.user.click(
    screen.getByRole("button", { name: "Share Noodles Plus" }),
  );
  // A new person, then all of it theirs.
  await shell.user.type(
    screen.getByRole("combobox", { name: "Who is this for" }),
    "Mom",
  );
  await shell.user.click(
    screen.getByRole("button", { name: "Share all of it with Mom" }),
  );
  expect(screen.queryByRole("form", { name: "Edit transaction" })).toBeNull();
  await shell.user.click(
    screen.getByRole("button", { name: /Mom’s share of Noodles Plus/ }),
  );
  const menu = within(screen.getByRole("dialog", { name: "Who this is for" }));
  await shell.user.click(
    menu.getByRole("button", { name: "Share a custom amount with Mom" }),
  );
  await shell.user.clear(screen.getByLabelText("Mom’s share"));
  await shell.user.type(screen.getByLabelText("Mom’s share"), "7.00");
  await shell.user.click(menu.getByRole("button", { name: "Share with Mom" }));
  const form = screen.getByRole("form", { name: "Edit transaction" });
  await shell.user.click(within(form).getByRole("button", { name: "Save" }));
  expect(
    within(form).getByText("Choose a category for your part of it."),
  ).toBeTruthy();
  await shell.user.click(
    within(form).getByRole("combobox", { name: "Category" }),
  );
  await shell.user.click(screen.getByRole("option", { name: /Gifts/ }));
  await shell.user.click(within(form).getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("form", { name: "Edit transaction" })).toBeNull();
  await waitForSaves();
  await shell.reload();
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  expect(
    within(transactionRow("Noodles Plus")).getByText("Gifts"),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", {
      name: "Mom’s share of Noodles Plus: $7.00. Change",
    }),
  ).toBeTruthy();
});

test("a split line can go entirely to someone under People", async () => {
  const book = execute(budgetFixture(), "owner", {
    type: "transaction.upsert",
    id: "noodles",
    transactionId: "noodles",
    accountId: "checking",
    date: "2026-10-05",
    amount: -2_000,
    payee: "Noodles Plus",
    lines: [
      { lineId: "mine", categoryId: "gifts", amount: -846 },
      { lineId: "mom", categoryId: "gifts", amount: -1_154 },
    ],
  });
  const shell = await renderShell({ book });
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  await shell.user.click(transactionRow("Noodles Plus"));
  await shell.user.keyboard("e");
  const form = screen.getByRole("form", { name: "Edit transaction" });
  await shell.user.click(
    within(form).getByRole("combobox", { name: "Line 2 category" }),
  );
  await shell.user.click(screen.getByRole("option", { name: "New person…" }));
  await shell.user.type(screen.getByLabelText("New person"), "Mom");
  await shell.user.click(screen.getByRole("button", { name: "Add" }));
  await shell.user.click(within(form).getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("form", { name: "Edit transaction" })).toBeNull();
  await shell.reload();
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  await shell.user.click(transactionRow("Noodles Plus"));
  await shell.user.keyboard("e");
  const saved = screen.getByRole("form", { name: "Edit transaction" });
  expect(
    within(saved).getByRole("combobox", { name: "Line 1 category" }),
  ).toHaveProperty("value", "Gifts");
  expect(
    within(saved).getByRole("combobox", { name: "Line 2 category" }),
  ).toHaveProperty("value", "Mom");
});

test("a refund owed in full to a person reopens with its person and saves without a category", async () => {
  let book = execute(withMom(), "owner", {
    type: "account.add",
    id: "card",
    accountId: "card",
    name: "Card",
    kind: "credit",
    openingBalance: 0,
  });
  book = execute(book, "owner", {
    type: "transaction.upsert",
    id: "purchase",
    transactionId: "purchase",
    accountId: "card",
    date: "2026-10-05",
    amount: -1_154,
    payee: "Noodles Plus",
    recordedAt: "2026-10-05T12:00:00Z",
    counterpartyShare: {
      accountId: personAccountId("mom"),
      amount: 1_154,
    },
  });
  book = execute(book, "owner", {
    type: "transaction.upsert",
    id: "refund",
    transactionId: "refund",
    accountId: "card",
    date: "2026-10-06",
    amount: 1_154,
    payee: "Noodles refund",
    counterpartyShare: {
      accountId: personAccountId("mom"),
      amount: 1_154,
    },
    recordedAt: "2026-10-06T12:00:00Z",
  });
  const shell = await renderShell({ book });
  await shell.user.click(
    within(
      screen.getByRole("navigation", { name: "Budget navigation" }),
    ).getByRole("link", { name: /^Card/ }),
  );
  await shell.user.click(transactionRow("Noodles refund"));
  await shell.user.keyboard("e");
  const form = screen.getByRole("form", { name: "Edit transaction" });
  expect(
    within(form).getByRole("combobox", { name: "Category" }),
  ).toHaveProperty("value", "Mom");
  await shell.user.click(within(form).getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("form", { name: "Edit transaction" })).toBeNull();
  await waitForSaves();
  expect(sent(shell.execute)).toMatchObject([
    {
      type: "transaction.upsert",
      transactionId: "refund",
      accountId: "card",
      amount: 1_154,
      counterpartyShare: { accountId: personAccountId("mom"), amount: 1_154 },
      categoryId: undefined,
    },
  ]);
  await shell.reload();
  await shell.user.click(
    within(
      screen.getByRole("navigation", { name: "Budget navigation" }),
    ).getByRole("link", { name: /^Card/ }),
  );
  expect(
    within(transactionRow("Noodles refund")).getByText("Mom"),
  ).toBeTruthy();
});

test("writing off a person's full share opens the editor to categorize the new personal cost", async () => {
  const book = execute(withMom(), "owner", {
    type: "transaction.upsert",
    id: "purchase",
    transactionId: "purchase",
    accountId: "checking",
    date: "2026-10-05",
    amount: -1_154,
    payee: "Noodles Plus",
    recordedAt: "2026-10-05T12:00:00Z",
    counterpartyShare: {
      accountId: personAccountId("mom"),
      amount: 1_154,
    },
  });
  const shell = await renderShell({ book });
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  await shell.user.click(transactionRow("Noodles Plus"));
  expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
  await shell.user.click(
    screen.getByRole("button", { name: /Mom’s share of Noodles Plus/ }),
  );
  await shell.user.click(screen.getByRole("button", { name: "Not shared" }));
  const form = screen.getByRole("form", { name: "Edit transaction" });
  await shell.user.click(
    within(form).getByRole("combobox", { name: "Category" }),
  );
  await shell.user.click(screen.getByRole("option", { name: /Gifts/ }));
  await shell.user.click(within(form).getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("form", { name: "Edit transaction" })).toBeNull();
  await waitForSaves();
  await shell.reload();
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  expect(
    within(transactionRow("Noodles Plus")).getByText("Gifts"),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /Mom’s share of Noodles Plus/ }),
  ).toBeNull();
});
