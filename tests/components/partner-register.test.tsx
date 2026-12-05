import { screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import {
  addMember,
  closePartnerLedger,
  createBook,
  execute,
} from "~/domain/engine";
import { withPeople } from "~/domain/people";
import { linkedPersonId } from "../domain/fixtures/people";
import {
  findToast,
  readyOverview,
  renderShell,
  transactionRow,
} from "./shell-harness";

function sharedBook() {
  const book = withPeople(
    addMember(
      createBook("owner", "Alan", "2026-10"),
      "partner",
      "Anna",
      "2026-10",
    ),
  );
  const withCategory = execute(book, "owner", {
    type: "category.add",
    id: "add-household",
    categoryId: "household",
    name: "Household",
  });
  const withPartnerCategory = execute(withCategory, "partner", {
    type: "category.add",
    id: "add-partner-food",
    categoryId: "food",
    name: "Food",
  });
  const withAccount = execute(withPartnerCategory, "partner", {
    type: "account.add",
    id: "add-partner-checking",
    accountId: "checking",
    name: "Checking",
    kind: "cash",
    date: "2026-10-01",
    openingBalance: 100_000,
  });
  // Anna's purchases, shared half with Alan.
  const shared = (id: string, payee: string, date: string, amount: number) =>
    ({
      type: "transaction.upsert",
      id: `share-${id}`,
      recordedAt: `${date}T12:00:00Z`,
      transactionId: id,
      accountId: "checking",
      date,
      payee,
      amount: -amount,
      status: "posted",
      categoryId: "food",
      counterpartyShare: {
        accountId: linkedPersonId(book, "partner"),
        amount: amount / 2,
      },
    }) as const;
  return execute(
    execute(
      withAccount,
      "partner",
      shared("groceries", "Groceries", "2026-10-12", 6_000),
    ),
    "partner",
    shared("pharmacy", "Pharmacy", "2026-10-11", 2_000),
  );
}

const ledger = () => within(screen.getByRole("group", { name: "Anna ledger" }));
const entryRow = (payee: string) =>
  ledger().getByRole("button", { name: new RegExp(payee) });

async function showLedger() {
  const shell = await renderShell({
    book: sharedBook(),
    overview: () => readyOverview({ partnerFirstName: "Anna" }),
  });
  await shell.user.click(
    await within(
      screen.getByRole("navigation", { name: "Budget navigation" }),
    ).findByRole("link", { name: /^Anna/ }),
  );
  return shell;
}

// The first click selects the entry; the second opens it at the field
// under the pointer.
async function openLedger() {
  const shell = await showLedger();
  await shell.user.click(entryRow("Groceries"));
  await shell.user.click(within(entryRow("Groceries")).getByText("-$30.00"));
  return shell;
}

test("an opened shared entry edits its amount and your category, in the row", async () => {
  const shell = await openLedger();
  const form = within(screen.getByRole("form", { name: "Edit shared entry" }));
  // Your share and the memo.
  expect(form.getAllByRole("textbox")).toHaveLength(2);
  expect(form.getByRole("textbox", { name: "Memo" })).toBeTruthy();
  expect(form.getAllByRole("combobox")).toHaveLength(1);
  expect(form.getByRole("combobox", { name: "Your category" })).toBeTruthy();
  expect(form.getByText("Groceries", { exact: true })).toBeTruthy();
  const amount = form.getByRole("textbox", { name: "Your share" });
  expect(amount).toHaveProperty("value", "30.00");
  // Nothing else to act on: the share is the only amount you set.
  expect(
    form.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Cancel", "Save"]);

  await shell.user.clear(amount);
  await shell.user.type(amount, "20");
  await shell.user.click(form.getByRole("button", { name: "Save" }));
  await findToast("Your share of Groceries is $20.00. Both budgets updated.");
  expect(screen.queryByRole("form", { name: "Edit shared entry" })).toBeNull();
  expect(within(entryRow("Groceries")).getByText("-$20.00")).toBeTruthy();
});

test("an amount over the shared total is refused and Cancel closes the row", async () => {
  const shell = await openLedger();
  const form = within(screen.getByRole("form", { name: "Edit shared entry" }));
  const amount = form.getByRole("textbox", { name: "Your share" });
  await shell.user.clear(amount);
  await shell.user.type(amount, "61");
  await shell.user.click(form.getByRole("button", { name: "Save" }));
  expect(form.getByText("A share can be at most $60.00.")).toBeTruthy();
  await shell.user.click(form.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("form", { name: "Edit shared entry" })).toBeNull();
});

test("your category for what your partner paid saves with its amount", async () => {
  const shell = await openLedger();
  const form = within(screen.getByRole("form", { name: "Edit shared entry" }));
  await shell.user.click(form.getByRole("combobox", { name: "Your category" }));
  await shell.user.click(screen.getByRole("option", { name: /Household/ }));
  const amount = form.getByRole("textbox", { name: "Your share" });
  await shell.user.clear(amount);
  await shell.user.type(amount, "25");
  await shell.user.click(form.getByRole("button", { name: "Save" }));
  await findToast("Your share of Groceries is $25.00. Both budgets updated.");
  const row = entryRow("Groceries");
  expect(within(row).getByText("Household")).toBeTruthy();
  expect(within(row).queryByText("Needs category")).toBeNull();
  expect(within(row).getByText("-$25.00")).toBeTruthy();
});

test("clicking an entry selects it, and clicking it again opens the field clicked", async () => {
  const shell = await showLedger();
  await shell.user.click(entryRow("Groceries"));
  expect(screen.queryByRole("form", { name: "Edit shared entry" })).toBeNull();
  expect(
    ledger()
      .getByRole("checkbox", { name: "Select Groceries" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    screen.getByRole("toolbar", { name: "Selected transactions" }),
  ).toBeTruthy();

  await shell.user.click(
    within(entryRow("Groceries")).getByText("Needs category"),
  );
  const form = within(screen.getByRole("form", { name: "Edit shared entry" }));
  expect(document.activeElement).toBe(
    form.getByRole("combobox", { name: "Your category" }),
  );
});

test("checked entries are categorized together from the action bar", async () => {
  const shell = await showLedger();
  await shell.user.click(
    ledger().getByRole("checkbox", { name: "Select Groceries" }),
  );
  await shell.user.click(
    ledger().getByRole("checkbox", { name: "Select Pharmacy" }),
  );
  const actionBar = within(
    screen.getByRole("toolbar", { name: "Selected transactions" }),
  );
  expect(actionBar.getByText("2 transactions")).toBeTruthy();
  await shell.user.click(actionBar.getByRole("button", { name: "Categorize" }));
  await shell.user.click(screen.getByRole("menuitem", { name: "Everyday" }));
  expect(screen.getByRole("menuitem", { name: "Household" })).toBeTruthy();
  await shell.user.keyboard("{ArrowRight}{End}{Enter}");
  await findToast("Categorized 2 transactions");
  for (const payee of ["Groceries", "Pharmacy"]) {
    expect(within(entryRow(payee)).getByText("Household")).toBeTruthy();
    expect(within(entryRow(payee)).queryByText("Needs category")).toBeNull();
  }
});

test("an open entry keeps what's typed when another entry is clicked", async () => {
  const shell = await openLedger();
  const form = within(screen.getByRole("form", { name: "Edit shared entry" }));
  const amount = form.getByRole("textbox", { name: "Your share" });
  await shell.user.clear(amount);
  await shell.user.type(amount, "12");
  await shell.user.click(entryRow("Pharmacy"));
  expect(
    within(screen.getByRole("form", { name: "Edit shared entry" })).getByRole(
      "textbox",
      { name: "Your share" },
    ),
  ).toHaveProperty("value", "12");
});

test("an entry you paid opens its transaction from the action bar", async () => {
  let book = execute(sharedBook(), "owner", {
    type: "account.add",
    id: "add-checking",
    accountId: "checking",
    name: "Checking",
    kind: "cash",
    openingBalance: 100_000,
  });
  book = execute(book, "owner", {
    type: "transaction.upsert",
    id: "dinner",
    transactionId: "dinner",
    accountId: "checking",
    date: "2026-10-14",
    amount: -8_000,
    payee: "Dinner",
    categoryId: "household",
    recordedAt: "2026-10-14T12:00:00Z",
    counterpartyShare: {
      accountId: linkedPersonId(book, "owner"),
      amount: 4_000,
    },
  });
  const shell = await renderShell({
    book,
    overview: () => readyOverview({ partnerFirstName: "Anna" }),
  });
  await shell.user.click(
    await within(
      screen.getByRole("navigation", { name: "Budget navigation" }),
    ).findByRole("link", { name: /^Anna/ }),
  );
  expect(ledger().queryByText("Shared")).toBeNull();
  await shell.user.click(entryRow("Dinner"));
  await shell.user.click(
    screen.getByRole("button", { name: "Open in Checking" }),
  );
  expect(screen.getByRole("heading", { name: "Checking" })).toBeTruthy();
  expect(transactionRow("Dinner").getAttribute("aria-current")).toBe("true");
});

test("a filter chosen for one person doesn't narrow the next person's ledger", async () => {
  // Anna's ledger is frozen as it stood when she left; Bea is the partner now.
  const former = closePartnerLedger(sharedBook(), "owner", {
    id: "anna",
    name: "Anna",
    at: "2026-10-20T12:00:00.000Z",
    by: "owner",
  });
  const { user } = await renderShell({
    book: withPeople(addMember(former, "bea", "Bea", "2026-10")),
    overview: () => readyOverview({ partnerFirstName: "Bea" }),
  });
  const people = within(
    screen.getByRole("navigation", { name: "Budget navigation" }),
  );
  await user.click(await people.findByRole("link", { name: /^Bea/ }));
  await user.click(screen.getByRole("button", { name: "Owed to you" }));
  expect(screen.getByRole("button", { name: "Owed to you" }).ariaPressed).toBe(
    "true",
  );

  await user.click(people.getByRole("link", { name: /^Anna/ }));
  expect(screen.getByRole("button", { name: "All" }).ariaPressed).toBe("true");
  expect(entryRow("Groceries")).toBeTruthy();
});

test("a memo on Anna's purchase saves for you both and shows in the ledger", async () => {
  const shell = await openLedger();
  const form = within(screen.getByRole("form", { name: "Edit shared entry" }));
  await shell.user.type(
    form.getByRole("textbox", { name: "Memo" }),
    "Sam’s farewell dinner",
  );
  await shell.user.click(form.getByRole("button", { name: "Save" }));
  await findToast("Saved the memo on Groceries. Anna sees it too.");
  expect(
    within(entryRow("Groceries")).getByText("Sam’s farewell dinner"),
  ).toBeTruthy();
  expect(within(entryRow("Groceries")).getByText("-$30.00")).toBeTruthy();
});

test("one click outside an opened entry closes it, unless it has changes", async () => {
  const shell = await openLedger();
  await shell.user.click(within(entryRow("Pharmacy")).getByText("Pharmacy"));
  expect(screen.queryByRole("form", { name: "Edit shared entry" })).toBeNull();

  await shell.user.click(entryRow("Groceries"));
  await shell.user.click(within(entryRow("Groceries")).getByText("-$30.00"));
  const form = within(screen.getByRole("form", { name: "Edit shared entry" }));
  await shell.user.type(form.getByRole("textbox", { name: "Memo" }), "Sam");
  await shell.user.click(within(entryRow("Pharmacy")).getByText("Pharmacy"));
  expect(form.getByText("Save or cancel this entry first.")).toBeTruthy();
  expect(form.getByRole("textbox", { name: "Memo" })).toHaveProperty(
    "value",
    "Sam",
  );
});
