import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import {
  addMember,
  execute,
  personAccountId,
  type Book,
} from "~/domain/engine";
import { withPeople } from "~/domain/people";
import type userEvent from "@testing-library/user-event";
import { SyncError } from "~/components/sync/transport";
import {
  budgetFixture,
  deferred,
  findToast,
  findTransactionRow,
  readyOverview,
  renderShell,
  waitForSaves,
  type Overview,
} from "./shell-harness";

// The household's budgets with one person, Mom, in the owner's.
const withMom = (book: Book) =>
  execute(withPeople(book), "owner", {
    type: "person.add",
    id: "add-mom",
    accountId: personAccountId("mom"),
    name: "Mom",
  });

// The imports the shell resolved and the bank facts it recorded for each,
// by import.
const resolvedImports = (shell: Awaited<ReturnType<typeof renderShell>>) =>
  shell.resolveImport.mock.calls
    .map(([input]) => input)
    .sort((a, b) => a.logicalId.localeCompare(b.logicalId));

const recorded = (logicalId: string, amount: number, extra = {}) => ({
  connectionId: "bank",
  logicalId,
  expectedFingerprint: logicalId.padEnd(64, "0"),
  expectedRevision: expect.any(Number) as number,
  command: expect.objectContaining({
    type: "transaction.upsert",
    accountId: "checking",
    date: "2026-10-12",
    amount,
    ...extra,
  }) as unknown,
});

// Picks how much of it is a person's, on their row under "Who is this for".
async function pickShare(
  user: ReturnType<typeof userEvent.setup>,
  person: string,
  amount: "half" | "all of it",
) {
  await user.click(
    screen.getByRole("button", { name: `Share ${amount} with ${person}` }),
  );
}

function bankImport(
  logicalId: string,
  payee: string,
  extra: Partial<Overview["imports"][number]> = {},
): Overview["imports"][number] {
  return {
    connectionId: "bank",
    logicalId,
    fingerprint: logicalId.padEnd(64, "0"),
    transactionId: undefined,
    categoryId: undefined,
    categoryName: null,
    providerAccountId: "provider-checking",
    accountId: "checking",
    date: "2026-10-12",
    payee,
    amount: -2500,
    pending: false,
    removed: false,
    needsMatchReview: false,
    error: null,
    history: [],
    reviewEvidence: [],
    quarantined: false,
    eligibility: "eligible",
    ...extra,
  };
}

test("mixed selections offer Share for eligible purchases and leave transfers selected", async () => {
  const shell = await renderShell({
    book: withMom(
      budgetFixture({
        seedCommands: [
          {
            type: "account.add",
            id: "savings",
            accountId: "savings",
            name: "Savings",
            kind: "cash",
            date: "2026-10-01",
            openingBalance: 0,
          },
          {
            type: "transaction.upsert",
            id: "transfer",
            transactionId: "transfer",
            accountId: "checking",
            transferAccountId: "savings",
            date: "2026-10-10",
            amount: -1000,
            payee: "Transfer",
          },
          {
            type: "transaction.upsert",
            id: "coffee",
            transactionId: "coffee",
            accountId: "checking",
            date: "2026-10-10",
            amount: -2500,
            payee: "Coffee",
            categoryId: "gifts",
          },
        ],
      }),
    ),
  });
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  for (const payee of ["Coffee", "Transfer to Savings"])
    await shell.user.click(
      screen.getByRole("checkbox", { name: `Select ${payee}` }),
    );
  await shell.user.click(
    within(
      screen.getByRole("toolbar", { name: "Selected transactions" }),
    ).getByRole("button", { name: "Share" }),
  );
  await pickShare(shell.user, "Mom", "all of it");
  await shell.user.click(
    screen.getByRole("button", { name: "Share 1 transaction" }),
  );
  await findToast("Shared 1 transaction");
  expect(
    screen
      .getByRole("checkbox", { name: "Select Transfer to Savings" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  await shell.reload();
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  expect(
    await screen.findByRole("button", {
      name: "Mom’s share of Coffee: $25.00. Change",
    }),
  ).toBeTruthy();
  expect(
    within(await findTransactionRow("Transfer to Savings")).getByText(
      "Category not needed",
      { exact: true },
    ),
  ).toBeTruthy();
});

test("sharing previews the whole selection before the server answers and restores only a refused import", async () => {
  const sending = deferred<void>();
  let refuse = true;
  const imports = [
    bankImport("coffee", "Imported coffee", { amount: -2501 }),
    bankImport("lunch", "Imported lunch", { amount: -1501 }),
  ];
  const { user } = await renderShell({
    book: withMom(
      budgetFixture({
        seedCommands: [
          {
            type: "transaction.upsert",
            id: "market",
            transactionId: "market",
            accountId: "checking",
            date: "2026-10-12",
            payee: "Market",
            amount: -1000,
            status: "posted",
          },
        ],
      }),
    ),
    overview: () => readyOverview({ imports }),
    execute: async (input, server) => {
      await sending.promise;
      return server.execute("owner", input);
    },
    resolveImport: (input, server) => {
      if (input.logicalId === "coffee" && refuse) {
        refuse = false;
        throw new SyncError(
          "rejected",
          "Your bank updated Imported coffee. Reopen Share before saving.",
        );
      }
      const result = server.execute("owner", {
        command: input.command!,
        baseRevision: input.expectedRevision,
        clientId: "import",
      });
      return { ...result, resolved: true };
    },
  });
  await user.click(screen.getByRole("link", { name: "All accounts" }));
  for (const payee of ["Market", "Imported coffee", "Imported lunch"])
    await user.click(screen.getByRole("checkbox", { name: `Select ${payee}` }));
  await user.click(
    within(
      screen.getByRole("toolbar", { name: "Selected transactions" }),
    ).getByRole("button", { name: "Share" }),
  );
  await pickShare(user, "Mom", "all of it");
  await user.click(
    screen.getByRole("button", { name: "Share 3 transactions" }),
  );
  expect(screen.queryByRole("form", { name: "Share transactions" })).toBeNull();
  for (const [payee, amount] of [
    ["Market", "$10.00"],
    ["Imported coffee", "$25.01"],
    ["Imported lunch", "$15.01"],
  ]) {
    expect(
      screen.getByRole("button", {
        name: `Mom’s share of ${payee}: ${amount}. Change`,
      }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("checkbox", { name: `Select ${payee}` }),
    ).toHaveLength(1);
  }
  expect(
    screen.queryByRole("toolbar", { name: "Selected transactions" }),
  ).toBeNull();
  await act(async () => sending.resolve());
  await findToast(/Your bank updated Imported coffee/);
  await waitFor(() =>
    expect(
      screen.queryByRole("button", {
        name: "Mom’s share of Imported coffee: $25.01. Change",
      }),
    ).toBeNull(),
  );
  expect(
    screen
      .getByRole("checkbox", { name: "Select Imported coffee" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    screen
      .getByRole("checkbox", { name: "Select Imported lunch" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(
    screen.getByRole("button", {
      name: "Mom’s share of Market: $10.00. Change",
    }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", {
      name: "Mom’s share of Imported lunch: $15.01. Change",
    }),
  ).toBeTruthy();
  await user.click(
    within(
      screen.getByRole("toolbar", { name: "Selected transactions" }),
    ).getByRole("button", { name: "Share" }),
  );
  await pickShare(user, "Mom", "all of it");
  await user.click(screen.getByRole("button", { name: "Share 1 transaction" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "Mom’s share of Imported coffee: $25.01. Change",
      }),
    ).toBeTruthy(),
  );
  await user.click(
    within(
      screen.getByRole("navigation", { name: "Budget navigation" }),
    ).getByRole("link", { name: /^Mom/ }),
  );
  expect(screen.getByText("$50.02", { selector: "dd" })).toBeTruthy();
});

test("a rejected import also rolls back edits made to its preview instead of creating an unlinked purchase", async () => {
  const sending = deferred<void>();
  const { user } = await renderShell({
    book: withMom(budgetFixture()),
    overview: () =>
      readyOverview({ imports: [bankImport("coffee", "Imported coffee")] }),
    resolveImport: async () => {
      await sending.promise;
      throw new SyncError(
        "rejected",
        "The bank changed Imported coffee. Review it before saving.",
      );
    },
  });
  await user.click(screen.getByRole("link", { name: "All accounts" }));
  await user.click(
    screen.getByRole("button", { name: "Share Imported coffee another way" }),
  );
  await pickShare(user, "Mom", "all of it");
  let form = within(screen.getByRole("form", { name: "Edit transaction" }));
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(screen.queryByRole("form", { name: "Edit transaction" })).toBeNull();
  await user.click(
    screen.getByRole("button", {
      name: "Mom’s share of Imported coffee: $25.00. Change",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Not shared" }));
  form = within(screen.getByRole("form", { name: "Edit transaction" }));
  await user.clear(form.getByLabelText("Payee", { exact: true }));
  await user.type(
    form.getByLabelText("Payee", { exact: true }),
    "Personal copy",
  );
  await user.type(
    form.getByRole("combobox", { name: "Category" }),
    "Gifts{Enter}",
  );
  await user.click(form.getByRole("button", { name: "Save" }));
  expect(
    screen.getByRole("checkbox", { name: "Select Personal copy" }),
  ).toBeTruthy();
  await act(async () => sending.resolve());
  await findToast(/The bank changed Imported coffee/);
  await waitFor(() =>
    expect(
      screen.queryByRole("checkbox", { name: "Select Personal copy" }),
    ).toBeNull(),
  );
  const recovered = within(
    screen.getByRole("form", { name: "Edit transaction" }),
  );
  expect(
    recovered.getByLabelText("Payee", { exact: true }).getAttribute("value"),
  ).toBe("Imported coffee");
  await user.click(recovered.getByRole("button", { name: "Cancel" }));
  expect(
    screen.getAllByRole("checkbox", { name: "Select Imported coffee" }),
  ).toHaveLength(1);
  expect(
    within(await findTransactionRow("Imported coffee")).getByText(
      "Needs category",
    ),
  ).toBeTruthy();
});

test("the action bar fully reimburses unequal imports to someone else without requiring a purpose category", async () => {
  const imports = [
    bankImport("coffee", "Imported coffee", { amount: -2501 }),
    bankImport("lunch", "Imported lunch", { amount: -1501 }),
  ];
  const shell = await renderShell({
    book: withMom(budgetFixture()),
    overview: () => readyOverview({ imports }),
  });
  const { user } = shell;
  await user.click(screen.getByRole("link", { name: "All accounts" }));
  await user.click(
    screen.getByRole("checkbox", { name: "Select Imported coffee" }),
  );
  await user.click(
    screen.getByRole("checkbox", { name: "Select Imported lunch" }),
  );
  await user.click(
    within(
      screen.getByRole("toolbar", { name: "Selected transactions" }),
    ).getByRole("button", { name: "Share" }),
  );
  await pickShare(user, "Mom", "all of it");
  const form = within(screen.getByRole("form", { name: "Share transactions" }));
  expect(
    form.queryByRole("combobox", { name: "Category for your portion" }),
  ).toBeNull();
  expect(form.getByText(/\$40.02 shared/)).toBeTruthy();
  await user.click(form.getByRole("button", { name: "Share 2 transactions" }));
  await waitFor(() => {
    expect(
      screen.getByRole("button", {
        name: "Mom’s share of Imported coffee: $25.01. Change",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Mom’s share of Imported lunch: $15.01. Change",
      }),
    ).toBeTruthy();
  });
  expect(
    within(await findTransactionRow("Imported coffee")).queryByText(
      "Needs category",
    ),
  ).toBeNull();
  expect(
    within(await findTransactionRow("Imported lunch")).queryByText(
      "Needs category",
    ),
  ).toBeNull();
  await waitForSaves();
  expect(resolvedImports(shell)).toEqual([
    recorded("coffee", -2501, {
      counterpartyShare: { accountId: "counterparty:person:mom", amount: 2501 },
    }),
    recorded("lunch", -1501, {
      counterpartyShare: { accountId: "counterparty:person:mom", amount: 1501 },
    }),
  ]);
});

test("the action bar splits each uncategorized import and categorizes only the personal portions", async () => {
  const imports = [
    bankImport("coffee", "Imported coffee", { amount: -2501 }),
    bankImport("lunch", "Imported lunch", { amount: -1501 }),
    bankImport("tiny", "One cent purchase", { amount: -1 }),
  ];
  const shell = await renderShell({
    book: withMom(addMember(budgetFixture(), "anna", "Anna budget", "2026-10")),
    overview: () => readyOverview({ imports, partnerFirstName: "Anna" }),
  });
  const { user } = shell;
  await user.click(screen.getByRole("link", { name: "All accounts" }));
  await user.click(
    screen.getByRole("checkbox", { name: "Select Imported coffee" }),
  );
  await user.click(
    screen.getByRole("checkbox", { name: "Select Imported lunch" }),
  );
  await user.click(
    screen.getByRole("checkbox", { name: "Select One cent purchase" }),
  );
  await user.click(
    within(
      screen.getByRole("toolbar", { name: "Selected transactions" }),
    ).getByRole("button", { name: "Share" }),
  );
  await pickShare(user, "Anna", "half");
  const form = within(screen.getByRole("form", { name: "Share transactions" }));
  await user.type(
    form.getByRole("combobox", { name: "Category for your portion" }),
    "Gifts{Enter}",
  );
  await user.click(form.getByRole("button", { name: "Share 3 transactions" }));
  await waitFor(() => {
    expect(
      screen.getByRole("button", {
        name: "Anna’s share of Imported coffee: $12.50. Change",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Anna’s share of Imported lunch: $7.50. Change",
      }),
    ).toBeTruthy();
  });
  expect(
    within(await findTransactionRow("Imported coffee")).getByText("Gifts", {
      exact: true,
    }),
  ).toBeTruthy();
  expect(
    within(await findTransactionRow("Imported lunch")).getByText("Gifts", {
      exact: true,
    }),
  ).toBeTruthy();
  await user.click(
    within(
      screen.getByRole("navigation", { name: "Budget navigation" }),
    ).getByRole("link", { name: /^Anna/ }),
  );
  const ledger = within(screen.getByRole("group", { name: "Anna ledger" }));
  expect(ledger.getByText("Imported coffee", { exact: true })).toBeTruthy();
  expect(ledger.getByText("Imported lunch", { exact: true })).toBeTruthy();
  await waitForSaves();
  expect(resolvedImports(shell)).toEqual([
    recorded("coffee", -2501, { categoryId: "gifts" }),
    recorded("lunch", -1501, { categoryId: "gifts" }),
    recorded("tiny", -1, { categoryId: "gifts" }),
  ]);
});

test("a refused shared import stays selected for retry while saved rows leave the selection", async () => {
  const imports = [
    bankImport("coffee", "Imported coffee"),
    bankImport("lunch", "Imported lunch"),
  ];
  let refuse = true;
  const { user } = await renderShell({
    book: withMom(addMember(budgetFixture(), "anna", "Anna budget", "2026-10")),
    overview: () => readyOverview({ imports, partnerFirstName: "Anna" }),
    resolveImport: (input, server) => {
      if (input.logicalId === "coffee" && refuse) {
        refuse = false;
        throw new SyncError(
          "rejected",
          "Your bank updated this transaction. Reopen Share before saving.",
        );
      }
      const result = server.execute("owner", {
        command: input.command!,
        baseRevision: input.expectedRevision,
        clientId: "import",
      });
      return { ...result, resolved: true };
    },
  });
  await user.click(screen.getByRole("link", { name: "All accounts" }));
  await user.click(
    screen.getByRole("checkbox", { name: "Select Imported coffee" }),
  );
  await user.click(
    screen.getByRole("checkbox", { name: "Select Imported lunch" }),
  );
  await user.click(
    within(
      screen.getByRole("toolbar", { name: "Selected transactions" }),
    ).getByRole("button", { name: "Share" }),
  );
  await pickShare(user, "Anna", "all of it");
  await user.click(
    within(screen.getByRole("form", { name: "Share transactions" })).getByRole(
      "button",
      { name: "Share 2 transactions" },
    ),
  );
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Your bank updated this transaction");
  expect(screen.queryByRole("form", { name: "Share transactions" })).toBeNull();
  expect(
    screen
      .getByRole("checkbox", { name: "Select Imported coffee" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(
    screen
      .getByRole("checkbox", { name: "Select Imported lunch" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  await user.click(
    within(
      screen.getByRole("toolbar", { name: "Selected transactions" }),
    ).getByRole("button", { name: "Share" }),
  );
  await pickShare(user, "Anna", "all of it");
  const form = within(screen.getByRole("form", { name: "Share transactions" }));
  expect(
    form.queryByRole("combobox", { name: "Category for your portion" }),
  ).toBeNull();
  await user.click(form.getByRole("button", { name: "Share 1 transaction" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "Anna’s share of Imported coffee: $25.00. Change",
      }),
    ).toBeTruthy(),
  );
  expect(
    screen.getAllByRole("checkbox", { name: "Select Imported lunch" }),
  ).toHaveLength(1);
});

test("sharing a saved purchase and a bank import keeps keyboard focus and needs no category for full shares", async () => {
  const imports = [bankImport("coffee", "Imported coffee", { amount: -1800 })];
  const { user } = await renderShell({
    book: withMom(
      addMember(
        budgetFixture({
          seedCommands: [
            {
              type: "transaction.upsert",
              id: "market",
              transactionId: "market",
              accountId: "checking",
              date: "2026-10-12",
              payee: "Market",
              amount: -3000,
              status: "posted",
            },
          ],
        }),
        "anna",
        "Anna budget",
        "2026-10",
      ),
    ),
    overview: () => readyOverview({ imports, partnerFirstName: "Anna" }),
  });
  await user.click(screen.getByRole("link", { name: "All accounts" }));
  await user.click(screen.getByRole("checkbox", { name: "Select Market" }));
  await user.click(
    screen.getByRole("checkbox", { name: "Select Imported coffee" }),
  );
  await user.click(
    within(
      screen.getByRole("toolbar", { name: "Selected transactions" }),
    ).getByRole("button", { name: "Share" }),
  );
  await pickShare(user, "Anna", "all of it");
  const form = within(screen.getByRole("form", { name: "Share transactions" }));
  const save = form.getByRole("button", { name: "Share 2 transactions" });
  expect(document.activeElement).toBe(save);
  expect(form.queryByRole("combobox")).toBeNull();
  await user.keyboard("{Enter}");
  await waitFor(() => {
    expect(
      screen.getByRole("button", {
        name: "Anna’s share of Market: $30.00. Change",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Anna’s share of Imported coffee: $18.00. Change",
      }),
    ).toBeTruthy();
  });
});

test.each([
  { pending: true, accountId: "checking", kind: "cash" },
  { pending: false, accountId: "checking", kind: "cash" },
  { pending: true, accountId: "card", kind: "credit" },
  { pending: false, accountId: "card", kind: "credit" },
])(
  "a bank purchase in $kind (pending: $pending) carries its chosen share into the editor and becomes one shared purchase",
  async ({ pending, accountId }) => {
    const imports = [
      bankImport("coffee", "Imported coffee", { pending, accountId }),
    ];
    const shell = await renderShell({
      book: withMom(
        addMember(
          budgetFixture({
            seedCommands: [
              {
                type: "account.add",
                id: "card",
                accountId: "card",
                name: "Card",
                kind: "credit",
                date: "2026-10-01",
                openingBalance: 0,
              },
            ],
          }),
          "anna",
          "Anna budget",
          "2026-10",
        ),
      ),
      overview: () => readyOverview({ imports, partnerFirstName: "Anna" }),
    });
    await shell.user.click(
      within(
        screen.getByRole("navigation", { name: "Budget navigation" }),
      ).getByRole("link", {
        name: accountId === "card" ? /^Card/ : /^Checking/,
      }),
    );
    // Half with the partner is the cell's own click.
    await shell.user.click(
      screen.getByRole("button", {
        name: "Share half of Imported coffee with Anna: $12.50",
      }),
    );

    const form = within(screen.getByRole("form", { name: "Edit transaction" }));
    expect(form.getByRole("combobox", { name: "Category" })).toBe(
      document.activeElement,
    );
    expect(form.getByRole("button", { name: /^Share / }).textContent).toContain(
      "$12.50",
    );
    expect(shell.resolveImport).not.toHaveBeenCalled();
    await shell.user.type(
      form.getByRole("combobox", { name: "Category" }),
      "Gifts{Enter}",
    );
    await shell.user.click(form.getByRole("button", { name: "Save" }));
    await findToast("Saved Imported coffee");
    expect(shell.resolveImport.mock.calls.map(([input]) => input)).toEqual([
      {
        connectionId: "bank",
        logicalId: "coffee",
        expectedFingerprint:
          "coffee0000000000000000000000000000000000000000000000000000000000",
        expectedRevision: expect.any(Number) as number,
        command: expect.objectContaining({
          type: "transaction.upsert",
          accountId,
          date: "2026-10-12",
          amount: -2500,
          payee: "Imported coffee",
          categoryId: "gifts",
          counterpartyShare: {
            accountId: "counterparty:person:linked-anna",
            amount: 1250,
          },
          status: pending ? "pending" : "posted",
        }) as unknown,
      },
    ]);
    const saved = within(await findTransactionRow("Imported coffee"));
    expect(saved.getByText("Gifts", { exact: true })).toBeTruthy();
    expect(saved.getByLabelText(pending ? "Pending" : "Cleared")).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: "Anna’s share of Imported coffee: $12.50. Change",
        }),
      ).toBeTruthy(),
    );
    expect(
      screen.getAllByRole("checkbox", { name: "Select Imported coffee" }),
    ).toHaveLength(1);
    await shell.user.click(
      within(
        screen.getByRole("navigation", { name: "Budget navigation" }),
      ).getByRole("link", { name: /^Anna/ }),
    );
    const ledger = within(screen.getByRole("group", { name: "Anna ledger" }));
    expect(ledger.getByText("Imported coffee", { exact: true })).toBeTruthy();
    expect(
      ledger.getAllByText("$12.50", { exact: true }).length,
    ).toBeGreaterThan(0);
  },
);

test("the register offers Share for purchases and categorized refunds while blocked imports and income stay excluded", async () => {
  const shell = await renderShell({
    book: withMom(
      budgetFixture({
        seedCommands: [
          {
            type: "account.add",
            id: "tracking",
            accountId: "tracking",
            name: "Tracking",
            kind: "tracking",
            date: "2026-10-01",
            openingBalance: 0,
          },
        ],
      }),
    ),
    overview: () =>
      readyOverview({
        imports: [
          bankImport("purchase", "Uncategorized purchase"),
          bankImport("refund", "Categorized refund", {
            amount: 1500,
            categoryId: "gifts",
            categoryName: "Gifts",
          }),
          bankImport("income", "Income", { amount: 10000 }),
          bankImport("zero", "Zero amount", { amount: 0 }),
          bankImport("removed", "Removed import", { removed: true }),
          bankImport("unmapped", "Unmapped import", { accountId: null }),
          bankImport("tracking", "Tracking import", { accountId: "tracking" }),
          bankImport("quarantined", "Quarantined import", {
            quarantined: true,
            eligibility: "eligible",
          }),
          bankImport("resolved", "Resolved import", {
            transactionId: "existing",
          }),
          bankImport("error", "Errored import", {
            error: "The bank changed this transaction",
          }),
          bankImport("match", "Import awaiting a match", {
            needsMatchReview: true,
          }),
        ],
      }),
  });
  await shell.user.click(screen.getByRole("link", { name: "All accounts" }));
  // Each row that can be shared offers half with Mom in one click, and
  // every other way beside it.
  for (const [payee, half] of [
    ["Uncategorized purchase", "$12.50"],
    ["Categorized refund", "$7.50"],
  ]) {
    expect(
      screen.getByRole("button", {
        name: `Share half of ${payee} with Mom: ${half}`,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: `Share ${payee} another way` }),
    ).toBeTruthy();
  }
  expect(screen.getAllByRole("button", { name: /^Share / })).toHaveLength(4);
});

// Two lines in Checking, Tea with Mom's half of it when shared.
const twoLines = (shared: boolean) =>
  execute(
    execute(withMom(budgetFixture()), "owner", {
      type: "transaction.upsert",
      id: "tea",
      transactionId: "tea",
      accountId: "checking",
      date: "2026-10-06",
      payee: "Tea",
      amount: -1_000,
      categoryId: "gifts",
      recordedAt: "2026-10-06T12:00:00Z",
      counterpartyShare: shared
        ? { accountId: personAccountId("mom"), amount: 500 }
        : undefined,
    }),
    "owner",
    {
      type: "transaction.upsert",
      id: "cake",
      transactionId: "cake",
      accountId: "checking",
      date: "2026-10-06",
      payee: "Cake",
      amount: -2_000,
      categoryId: "gifts",
    },
  );

async function shareBoth(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("link", { name: /^Checking/ }));
  await user.click(screen.getByRole("checkbox", { name: "Select Tea" }));
  await user.click(screen.getByRole("checkbox", { name: "Select Cake" }));
  await user.click(
    within(
      screen.getByRole("toolbar", { name: "Selected transactions" }),
    ).getByRole("button", { name: "Share" }),
  );
  return within(
    screen.getByRole("dialog", { name: "Share selected transactions" }),
  );
}

test("the selection's Share has no Not shared when nothing selected is shared", async () => {
  const { user } = await renderShell({ book: twoLines(false) });
  const popover = await shareBoth(user);
  expect(
    popover.getByRole("button", { name: "Share half with Mom" }),
  ).toBeTruthy();
  expect(popover.queryByRole("button", { name: "Not shared" })).toBeNull();
});

test("the selection's Not shared clears the share from every selected line that had one", async () => {
  const { user, reload } = await renderShell({ book: twoLines(true) });
  const popover = await shareBoth(user);
  expect(
    screen.getByRole("button", { name: "Mom’s share of Tea: $5.00. Change" }),
  ).toBeTruthy();
  await user.click(popover.getByRole("button", { name: "Not shared" }));
  await user.click(
    within(screen.getByRole("form", { name: "Share transactions" })).getByRole(
      "button",
      { name: "Share 2 transactions" },
    ),
  );
  await waitForSaves();
  await reload();
  await user.click(screen.getByRole("link", { name: /^Checking/ }));
  for (const payee of ["Tea", "Cake"]) {
    expect(
      within(await findTransactionRow(payee)).getByText("Gifts", {
        exact: true,
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: new RegExp(`share of ${payee}`) }),
    ).toBeNull();
  }
});
