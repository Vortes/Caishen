import { screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { addMember, execute, personAccountId } from "~/domain/engine";
import { withPeople } from "~/domain/people";
import { withPerson } from "../domain/fixtures/people";
import { assignedAmount, assignedField } from "./assignment-controls";
import {
  budgetFixture,
  openTransaction,
  sent,
  findToast,
  findTransactionRow,
  readyOverview,
  renderShell,
  transactionRow,
  waitForSaves,
} from "./shell-harness";

const mom = personAccountId("mom");
const withMom = () => withPerson(budgetFixture(), "owner", "Mom");

const sidebar = () =>
  within(screen.getByRole("navigation", { name: "Budget navigation" }));
const plan = () => within(screen.getByRole("group", { name: "Categories" }));

test("People lists each person in the sidebar and leads the plan with their envelope", async () => {
  // A person with a float isn't settled, so they stay in the list.
  await renderShell({
    book: execute(withMom(), "owner", {
      type: "assign",
      id: "float",
      categoryId: "envelope:person:mom",
      month: "2026-10",
      amount: 5_000,
    }),
  });

  const people = sidebar().getByRole("button", { name: /^People/ });
  expect(people.getAttribute("aria-expanded")).toBe("true");
  expect(sidebar().getByRole("link", { name: /^Mom/ })).toBeTruthy();

  // The column header's toggle opens and folds every group.
  const groups = plan()
    .getAllByRole("button", { expanded: true })
    .map((button) => button.getAttribute("aria-label"))
    .filter((name) => name !== "Collapse all groups");
  expect(groups[0]).toMatch(/^People/);
  expect(plan().getByRole("checkbox", { name: "Select Mom" })).toBeTruthy();
  // People holds only the system's envelopes.
  expect(
    plan().queryByRole("button", { name: "Add a category to People" }),
  ).toBeNull();
  expect(
    plan().getByRole("button", { name: "Add a category to Everyday" }),
  ).toBeTruthy();
});

const readyToAssign = () =>
  screen
    .getByText("Ready to Assign")
    .closest("section")!
    .querySelector("strong")!.textContent;

async function setFloat(
  user: Awaited<ReturnType<typeof renderShell>>["user"],
  amount: string,
) {
  await user.click(assignedAmount("Mom"));
  const field = assignedField("Mom");
  await user.clear(field);
  await user.type(field, `${amount}{Enter}`);
}

test("a float on a person comes out of Ready to Assign and shows as the envelope's available money", async () => {
  const { user } = await renderShell({ book: withMom() });
  expect(readyToAssign()).toBe("$900.00");

  await setFloat(user, "200");

  expect(readyToAssign()).toBe("$700.00");
  expect(
    plan().getByRole("button", {
      name: /^\$200\.00 available in Mom\./,
    }),
  ).toBeTruthy();
});

const property = (label: string) =>
  within(screen.getByRole("complementary", { name: "Details" })).getByText(
    label,
    { exact: true },
  ).nextElementSibling!.textContent;

test.each([
  { dinner: false, owed: "$0.00", available: "$200.00" },
  { dinner: true, owed: "-$20.00", available: "$180.00" },
])(
  "the envelope shows $available available after deducting $owed from its float",
  async ({ dinner, owed, available }) => {
    const { user } = await renderShell({
      book: dinner ? momOwes() : withMom(),
    });
    await setFloat(user, "200");

    await user.click(plan().getByRole("checkbox", { name: "Select Mom" }));

    expect(property("Float")).toBe("$200.00");
    expect(property("Owed to you")).toBe(owed);
    expect(property("Available")).toBe(available);
    expect(property("Account")).toBe("Mom");
  },
);

test("with a partner, People lists the partner by first name before everyone else", async () => {
  // A member's name is their budget's; the first name is their profile's.
  let book = withPeople(addMember(withMom(), "zoe", "Home budget", "2026-10"));
  book = execute(book, "owner", {
    type: "assign",
    id: "float",
    categoryId: "envelope:person:mom",
    month: "2026-10",
    amount: 5_000,
  });
  await renderShell({
    book,
    overview: () => readyOverview({ partnerFirstName: "Zoe" }),
  });

  await waitFor(() =>
    expect(
      sidebar()
        .getAllByRole("link", { name: /^(Zoe|Mom|Partner)/ })
        .map((button) => button.textContent?.replace(/\$.*/, "")),
    ).toEqual(["Zoe", "Mom"]),
  );
});

test("a person with nothing owed folds under Settled, and their register explains where its entries come from and offers no way to add one", async () => {
  const { user } = await renderShell({ book: withMom() });

  expect(sidebar().queryByRole("link", { name: /^Mom/ })).toBeNull();
  await user.click(sidebar().getByRole("button", { name: "Show settled (1)" }));
  await user.click(sidebar().getByRole("link", { name: /^Mom/ }));

  expect(screen.getByText("Nothing owed yet.")).toBeTruthy();
  expect(
    screen.getByText(/When you pay for Mom, give the expense a share/),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add transaction" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Reconcile" })).toBeNull();
  expect(screen.queryByRole("button", { name: "File import" })).toBeNull();
  // No bank clears these entries, so the balance is simply what's owed.
  expect(screen.queryByText("Cleared")).toBeNull();
  expect(
    screen.getByText("You and Mom are even").nextElementSibling?.textContent,
  ).toBe("$0.00");
});

function sharedWithMom() {
  return execute(withMom(), "owner", {
    type: "transaction.upsert",
    id: "noodles",
    transactionId: "noodles",
    accountId: "checking",
    date: "2026-10-05",
    amount: -1_154,
    payee: "Noodles Plus",
    recordedAt: "2026-10-05T12:00:00Z",
    counterpartyShare: { accountId: mom, amount: 1_154 },
  });
}

const momLedger = () =>
  within(screen.getByRole("group", { name: "Mom ledger" }));

test("Enter keeps a person's selected entry in place, and the action bar opens its transaction", async () => {
  const { user } = await renderShell({ book: sharedWithMom() });
  await user.click(sidebar().getByRole("link", { name: /^Mom/ }));
  const row = momLedger().getByRole("button", { name: /Noodles Plus/ });
  await user.click(row);
  await user.keyboard("{Enter}");

  expect(screen.getByRole("heading", { name: "Mom" })).toBeTruthy();
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(screen.queryByRole("form", { name: "Edit shared entry" })).toBeNull();

  await user.click(screen.getByRole("button", { name: "Open in Checking" }));
  expect(screen.getByRole("heading", { name: "Checking" })).toBeTruthy();
  expect(
    within(screen.getByRole("group", { name: "Transactions" })).getByRole(
      "button",
      { name: /Noodles Plus/, current: true },
    ),
  ).toBeTruthy();
});

test("reducing a full share in a person's ledger brings the edits to the account for categorization", async () => {
  const shell = await renderShell({ book: sharedWithMom() });
  const { user } = shell;
  await user.click(sidebar().getByRole("link", { name: /^Mom/ }));
  await user.dblClick(
    momLedger().getByRole("button", { name: /Noodles Plus/ }),
  );
  const ledger = within(
    screen.getByRole("form", { name: "Edit shared entry" }),
  );
  const share = ledger.getByRole("textbox", { name: "Mom’s share" });
  await user.clear(share);
  await user.type(share, "7");
  await user.type(ledger.getByRole("textbox", { name: "Memo" }), "Lunch");
  await user.click(ledger.getByRole("button", { name: "Save" }));

  expect(screen.getByRole("heading", { name: "Checking" })).toBeTruthy();
  const form = within(screen.getByRole("form", { name: "Edit transaction" }));
  await user.click(form.getByRole("combobox", { name: "Category" }));
  await user.click(screen.getByRole("option", { name: /Gifts/ }));
  await user.click(form.getByRole("button", { name: "Save" }));
  await waitForSaves();
  expect(sent(shell.execute)).toMatchObject([
    {
      type: "transaction.upsert",
      transactionId: "noodles",
      categoryId: "gifts",
      memo: "Lunch",
      counterpartyShare: { accountId: mom, amount: 700 },
    },
  ]);
});

test("only a ledger that runs both ways splits into Owed to you and Owed by you", async () => {
  const { user } = await renderShell({
    book: withPeople(
      addMember(sharedWithMom(), "anna", "Home budget", "2026-10"),
    ),
    overview: () => readyOverview({ partnerFirstName: "Anna" }),
  });
  await user.click(sidebar().getByRole("link", { name: /^Mom/ }));
  expect(
    momLedger().getByRole("button", { name: /Noodles Plus/ }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Owed by you" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Owed to you" })).toBeNull();

  await user.click(sidebar().getByRole("link", { name: /^Anna/ }));
  expect(screen.getByRole("button", { name: "Owed to you" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Owed by you" })).toBeTruthy();
});

test("a new transaction can't go to a counterparty account or into a paired envelope", async () => {
  const { user, execute: submit } = await renderShell({
    book: execute(withMom(), "owner", {
      type: "account.add",
      id: "savings",
      accountId: "savings",
      name: "Savings",
      kind: "cash",
      date: "2026-10-01",
      openingBalance: 0,
    }),
  });
  const form = within(await openTransaction(user));
  const payee = form.getByLabelText("Payee", { exact: true });
  await user.click(payee);
  expect(
    screen.getByRole("option", { name: "Transfer to Savings" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("option", { name: /^(?:Transfer (?:to|from) )?Mom/ }),
  ).toBeNull();
  await user.type(payee, "Bookshop");
  await user.type(form.getByLabelText("Outflow", { exact: true }), "15.00");

  await user.click(form.getByRole("combobox", { name: "Category" }));
  expect(screen.getByRole("option", { name: /Gifts/ })).toBeTruthy();
  // Mom is offered once, as the person the whole purchase is for, never
  // as her envelope.
  await user.click(screen.getByRole("option", { name: /^Mom/ }));
  await user.click(form.getByRole("button", { name: "Save" }));
  await waitForSaves();
  expect(sent(submit).at(-1)).toMatchObject({
    type: "transaction.upsert",
    counterpartyShare: { accountId: mom, amount: 1_500 },
  });
});

test("categorizing selected transactions doesn't offer a paired envelope", async () => {
  const { user } = await renderShell({
    book: execute(
      budgetFixture({
        seedCommands: [
          {
            type: "transaction.upsert",
            id: "seed-market",
            transactionId: "market",
            accountId: "checking",
            date: "2026-10-10",
            payee: "Market",
            amount: -2500,
            status: "posted",
          },
        ],
      }),
      "owner",
      { type: "person.add", id: "add-mom", accountId: mom, name: "Mom" },
    ),
  });
  await user.click(sidebar().getByRole("link", { name: /^Checking/ }));
  await user.click(screen.getByRole("checkbox", { name: "Select Market" }));
  await user.click(
    within(
      screen.getByRole("toolbar", { name: "Selected transactions" }),
    ).getByRole("button", { name: "Categorize" }),
  );
  const menu = within(
    screen.getByRole("menu", { name: "Categorize transactions" }),
  );
  expect(menu.queryByRole("menuitem", { name: "People" })).toBeNull();
  await user.click(menu.getByRole("menuitem", { name: "Everyday" }));
  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("menuitem", { name: /Gifts/ })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: /^Mom/ })).toBeNull();
});

// Mom owes the owner $20.00 for a dinner paid from checking.
const momOwes = () =>
  execute(withMom(), "owner", {
    type: "transaction.upsert",
    id: "dinner",
    transactionId: "dinner",
    accountId: "checking",
    date: "2026-10-05",
    payee: "Dinner",
    amount: -2_000,
    recordedAt: "2026-10-05T12:00:00Z",
    counterpartyShare: { accountId: mom, amount: 2_000 },
  });

const lunch = () =>
  execute(withMom(), "owner", {
    type: "transaction.upsert",
    id: "lunch",
    transactionId: "lunch",
    accountId: "checking",
    date: "2026-10-06",
    payee: "Lunch",
    amount: -3_000,
    categoryId: "gifts",
  });

// The other ways to share Lunch, behind the caret beside its one-click half.
async function otherWays(
  user: Awaited<ReturnType<typeof renderShell>>["user"],
) {
  await user.click(
    screen.getByRole("button", { name: "Share Lunch another way" }),
  );
  return within(screen.getByRole("dialog", { name: "Who this is for" }));
}

const names = (menu: Awaited<ReturnType<typeof otherWays>>) =>
  menu.getAllByRole("rowheader").map((name) => name.textContent);

test("the Share cell splits half with the only person in one click", async () => {
  const { user } = await renderShell({ book: lunch() });
  await user.click(sidebar().getByRole("link", { name: /^Checking/ }));
  await user.click(
    screen.getByRole("button", {
      name: "Share half of Lunch with Mom: $15.00",
    }),
  );

  expect(
    await screen.findByRole("button", {
      name: "Mom’s share of Lunch: $15.00. Change",
    }),
  ).toBeTruthy();
});

test("a name typed in Who is this for adds that person with the share", async () => {
  const { user, execute } = await renderShell({ book: lunch() });
  await user.click(sidebar().getByRole("link", { name: /^Checking/ }));
  const menu = await otherWays(user);
  await user.type(
    menu.getByRole("combobox", { name: "Who is this for" }),
    "Sam",
  );
  await waitForSaves();
  expect(sent(execute)).not.toContainEqual(
    expect.objectContaining({ type: "person.add" }),
  );
  expect(sidebar().queryByRole("link", { name: /^Sam/ })).toBeNull();
  await user.click(
    menu.getByRole("button", { name: "Share all of it with Sam" }),
  );

  expect(
    await screen.findByRole("button", {
      name: "Sam’s share of Lunch: $30.00. Change",
    }),
  ).toBeTruthy();
  await user.click(sidebar().getByRole("link", { name: /^Sam/ }));
  expect(screen.getByText("Sam owes you").nextElementSibling?.textContent).toBe(
    "$30.00",
  );
});

test("New person shows only for a typed name nobody has, and takes the highlight once nothing else matches", async () => {
  const { user } = await renderShell({ book: lunch() });
  await user.click(sidebar().getByRole("link", { name: /^Checking/ }));
  const menu = await otherWays(user);
  expect(names(menu)).toEqual(["Mom"]);

  const who = menu.getByRole("combobox", { name: "Who is this for" });
  await user.keyboard("Mom");
  expect(names(menu)).toEqual(["Mom"]);
  await user.clear(who);
  await user.keyboard("Sa");
  expect(names(menu)).toEqual(["New person “Sa”"]);
  expect(
    document
      .getElementById(who.getAttribute("aria-activedescendant") ?? "")
      ?.getAttribute("aria-label"),
  ).toBe("Share half with Sa");
  await user.keyboard("m{Enter}");

  expect(
    await screen.findByRole("button", {
      name: "Sam’s share of Lunch: $15.00. Change",
    }),
  ).toBeTruthy();
});

test("among several people and no partner, the cell offers half with the first of them and the other ways list them last", async () => {
  const book = execute(lunch(), "owner", {
    type: "person.add",
    id: "add-sam",
    accountId: personAccountId("sam"),
    name: "Sam",
  });
  const { user } = await renderShell({ book });
  await user.click(sidebar().getByRole("link", { name: /^Checking/ }));
  expect(
    screen.getByRole("button", {
      name: "Share half of Lunch with Mom: $15.00",
    }),
  ).toBeTruthy();
  const menu = await otherWays(user);
  expect(names(menu)).toEqual(["Sam", "Mom"]);
  // Nothing is shared yet, so there is nothing for Not shared to clear.
  expect(menu.queryByRole("button", { name: "Not shared" })).toBeNull();
});

test("the partner takes the cell's one click, and under the other ways follows everyone else without their half", async () => {
  const book = withPeople(addMember(lunch(), "anna", "Home budget", "2026-10"));
  const { user } = await renderShell({
    book,
    overview: () => readyOverview({ partnerFirstName: "Anna" }),
  });
  await user.click(sidebar().getByRole("link", { name: /^Checking/ }));
  expect(
    screen.getByRole("button", {
      name: "Share half of Lunch with Anna: $15.00",
    }),
  ).toBeTruthy();
  const menu = await otherWays(user);
  // One flat list of names: nothing marks who is on Caishen.
  expect(names(menu)).toEqual(["Mom", "Anna"]);
  for (const amount of ["half", "all of it", "a custom amount"])
    expect(
      menu.getByRole("button", { name: `Share ${amount} with Mom` }),
    ).toBeTruthy();
  // Anna's half was the cell's click, so it isn't offered again.
  expect(
    menu.queryByRole("button", { name: "Share half with Anna" }),
  ).toBeNull();
  for (const amount of ["all of it", "a custom amount"])
    expect(
      menu.getByRole("button", { name: `Share ${amount} with Anna` }),
    ).toBeTruthy();
});

test("a repayment recorded from a person's register clears what they owe", async () => {
  const { user, reload } = await renderShell({ book: momOwes() });
  await user.click(sidebar().getByRole("link", { name: /^Mom/ }));
  expect(screen.getByText("Mom owes you").nextElementSibling?.textContent).toBe(
    "$20.00",
  );

  await user.click(screen.getByRole("button", { name: "Record repayment" }));
  const popover = within(
    screen.getByRole("dialog", { name: "Record a repayment from Mom" }),
  );
  // What Mom owes and the only cash account are filled in.
  expect(popover.getByLabelText("Amount")).toHaveProperty("value", "20.00");
  await user.click(popover.getByRole("button", { name: "Record" }));

  expect(
    (await screen.findByText("You and Mom are even")).nextElementSibling
      ?.textContent,
  ).toBe("$0.00");
  expect(screen.getByText("Repayment")).toBeTruthy();
  await waitForSaves();
  await reload();
  await user.click(sidebar().getByRole("link", { name: /^Mom/ }));
  expect(
    screen.getByText("You and Mom are even").nextElementSibling?.textContent,
  ).toBe("$0.00");
  expect(screen.getByText("Repayment")).toBeTruthy();
});

async function openPeopleSettings(
  user: Awaited<ReturnType<typeof renderShell>>["user"],
) {
  await user.click(screen.getByRole("button", { name: "Component budget" }));
  await user.click(screen.getByRole("menuitem", { name: "Settings" }));
  await user.click(screen.getByRole("link", { name: "People" }));
}

test("a person is renamed from the People settings page", async () => {
  const { user, reload } = await renderShell({ book: momOwes() });
  await openPeopleSettings(user);
  await screen.findByRole("heading", { name: "Other people" });
  expect(screen.getByText("Mom owes you $20.00.")).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "Rename" }));
  const name = screen.getByLabelText("Name");
  await user.clear(name);
  await user.type(name, "Mother");
  await user.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByText("Mother")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  await waitForSaves();
  // A reload lands on the budget, where the sidebar names each person.
  window.history.replaceState(null, "", "/app");
  await reload();
  expect(sidebar().getByRole("link", { name: /^Mother/ })).toBeTruthy();
  expect(sidebar().queryByRole("link", { name: /^Mom/ })).toBeNull();
});

test("People settings refuse to write an invitation to your own email", async () => {
  const { user } = await renderShell({ book: momOwes() });
  await openPeopleSettings(user);
  const email = await screen.findByLabelText("Their email");
  // The owner signs in as owner@example.com.
  await user.type(email, " Owner@Example.com ");
  await user.click(screen.getByRole("button", { name: "Write invitation" }));

  expect(screen.getByText("That’s your own email. Enter theirs.")).toBeTruthy();
  expect(
    screen.queryByRole("region", { name: "The card your partner receives" }),
  ).toBeNull();

  await user.clear(email);
  await user.type(email, "partner@example.com");
  expect(screen.queryByText("That’s your own email. Enter theirs.")).toBeNull();
});

// Mom owes $20 for dinner, and the bank brought in her $20 payment to the
// Sapphire card as a statement credit.
const momPaidTheCard = () => {
  let book = execute(momOwes(), "owner", {
    type: "account.add",
    id: "add-card",
    accountId: "sapphire",
    name: "Sapphire",
    kind: "credit",
    date: "2026-10-01",
    openingBalance: 0,
  });
  book = execute(book, "owner", {
    type: "transaction.upsert",
    id: "payment",
    transactionId: "payment",
    accountId: "sapphire",
    date: "2026-10-07",
    payee: "Payment Thank You",
    amount: 2_000,
    recordedAt: "2026-10-07T12:00:00Z",
  });
  return book;
};

test("a card payment Mom made becomes her repayment from the action bar, and back", async () => {
  const { user, reload } = await renderShell({ book: momPaidTheCard() });
  const paidBackBy = async () => {
    await user.click(sidebar().getByRole("link", { name: /^Sapphire/ }));
    await user.click(transactionRow("Payment Thank You"));
    await user.click(
      within(
        screen.getByRole("toolbar", { name: "Selected transactions" }),
      ).getByRole("button", { name: "Paid back by" }),
    );
    return within(screen.getByRole("menu", { name: "Who paid it" }));
  };

  await user.click(
    (await paidBackBy()).getByRole("menuitem", { name: /^Mom/ }),
  );
  await findToast("Recorded $20.00 from Mom");
  expect(
    within(await findTransactionRow("Payment Thank You")).getByText(
      "Transfer: Mom",
    ),
  ).toBeTruthy();
  await waitForSaves();
  await reload();
  // Even now, Mom folds under the settled people.
  await user.click(sidebar().getByRole("button", { name: /^Show settled/ }));
  await user.click(sidebar().getByRole("link", { name: /^Mom/ }));
  expect(
    screen.getByText("You and Mom are even").nextElementSibling?.textContent,
  ).toBe("$0.00");

  await user.click(
    (await paidBackBy()).getByRole("menuitem", { name: /^Not a repayment/ }),
  );
  await findToast("$20.00 is a statement credit again");
  expect(
    within(await findTransactionRow("Payment Thank You")).getByText(
      "Statement credit",
    ),
  ).toBeTruthy();
  await user.click(sidebar().getByRole("link", { name: /^Mom/ }));
  expect(screen.getByText("Mom owes you").nextElementSibling?.textContent).toBe(
    "$20.00",
  );
});

test("Paid back by weighs what someone owed when the payment arrived, not what they owe now", async () => {
  // Mom also paid the $20 back into checking the next day, so she owes
  // nothing now, but she owed $20 when the card payment came in.
  const book = execute(momPaidTheCard(), "owner", {
    type: "counterparty.receive",
    id: "cash-back",
    counterpartyAccountId: mom,
    cashAccountId: "checking",
    date: "2026-10-08",
    amount: 2_000,
    recordedAt: "2026-10-08T12:00:00Z",
  });
  const { user } = await renderShell({ book });
  await user.click(sidebar().getByRole("link", { name: /^Sapphire/ }));
  await user.click(transactionRow("Payment Thank You"));
  await user.click(
    within(
      screen.getByRole("toolbar", { name: "Selected transactions" }),
    ).getByRole("button", { name: "Paid back by" }),
  );

  const choice = within(
    screen.getByRole("menu", { name: "Who paid it" }),
  ).getByRole("menuitem", { name: /^Mom/ });
  expect(choice.getAttribute("aria-disabled")).toBeNull();
  expect(choice.textContent).toContain("Owed you $20.00 on Oct 7");
});
