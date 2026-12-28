import {
  act,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { useBankAccountSetupForm } from "~/components/banks/bank-account-setup";
import type { State } from "~/components/budget/types";
import { SyncError } from "~/components/sync/transport";
import { TRPCReactProvider, type RouterInputs } from "~/trpc/react";
import { componentFetch } from "./component-server";
import {
  budgetFixture,
  deferred,
  readyOverview,
  renderShell,
} from "./shell-harness";
import { FakeServer } from "./sync/fake-server";

function connection(): State["connections"][number] {
  return {
    id: "discover",
    itemId: "discover-item",
    institutionId: "discover-bank",
    institutionName: "Discover",
    error: null,
    lastSyncedAt: new Date(),
    lastAttemptAt: new Date(),
    status: "connected",
    consentExpiresAt: null,
    lastSuccessfulUpdateAt: null,
    lastFailedUpdateAt: null,
    newAccountsAvailable: false,
    transactionStatus: "HISTORICAL_UPDATE_COMPLETE",
    synchronizedAccountIds: [],
    accountMappings: {},
    accounts: [
      {
        accountId: "loan",
        name: "Discover personal loan",
        officialName: null,
        mask: "3460",
        type: "loan",
        subtype: "consumer",
        currentBalance: null,
        availableBalance: null,
        currency: "USD",
      },
    ],
  };
}

test.each([false, true])(
  "a partial bank response keeps all mapped cards visible and refreshes only the returned card (cached details: %s)",
  async (retainDetails) => {
    const cards = [
      { id: "gold", name: "Amex Gold" },
      { id: "everyday", name: "Amex EveryDay" },
      { id: "business", name: "My Business Platinum" },
      { id: "platinum", name: "Personal Platinum" },
      { id: "blue", name: "Blue Cash Preferred" },
    ];
    const bank: State["connections"][number] = {
      ...connection(),
      institutionName: "American Express",
      accountMappings: Object.fromEntries(
        cards.map(({ id }) => [
          `provider-${id}`,
          { accountId: id, startDate: "2026-10-02" },
        ]),
      ),
      accounts: [
        {
          accountId: "provider-business",
          name: "Business Platinum Card",
          officialName: null,
          mask: "1005",
          type: "credit",
          subtype: "credit card",
          currentBalance: 123.45,
          availableBalance: null,
          currency: "USD",
        },
      ],
    };
    if (retainDetails) {
      bank.unavailableAccountIds = [
        "provider-gold",
        "provider-everyday",
        "provider-platinum",
        "provider-blue",
      ];
      bank.accounts.push(
        ...cards
          .filter(({ id }) => id !== "business")
          .map(({ id, name }) => ({
            ...bank.accounts[0]!,
            accountId: `provider-${id}`,
            name,
            mask: "9999",
            currentBalance: 999,
          })),
      );
    }
    const shell = await renderShell({
      seedCommands: cards.map(({ id, name }) => ({
        type: "account.add",
        id: `add-${id}`,
        accountId: id,
        name,
        kind: "credit",
        date: "2026-10-01",
        openingBalance: 0,
      })),
      overview: () => readyOverview({ connections: [bank] }),
    });
    await shell.user.click(screen.getByRole("button", { name: "Banks" }));
    const accounts = screen.getByRole("list", {
      name: "American Express accounts in your budget",
    });
    expect(within(accounts).getAllByRole("listitem")).toHaveLength(5);
    for (const { id, name } of cards) {
      const row = within(within(accounts).getByText(name).closest("li")!);
      if (id === "business") {
        expect(row.getByText("-$123.45")).toBeTruthy();
        expect(row.queryByText("Not shared")).toBeNull();
      } else {
        expect(row.getByText("Not shared")).toBeTruthy();
        expect(row.queryByText(/\$/)).toBeNull();
      }
    }
    await shell.user.click(
      screen.getByRole("button", { name: "American Express options" }),
    );
    const menu = await screen.findByRole("menu");
    expect(
      within(menu).queryByRole("menuitem", { name: /^(Add|Review) / }),
    ).toBeNull();
    expect(
      within(menu).getByText("Restore updates for 4 not shared"),
    ).toBeTruthy();
    expect(
      within(menu).getByText("Your accounts and history stay"),
    ).toBeTruthy();
  },
);

test("a re-shared checking account whose Plaid id changed shows as shared with its fresh balance and is not offered again", async () => {
  // After the server recognized the account by its persistent id, the mapping
  // names the new Plaid id and the old id is gone from the catalog.
  const bank: State["connections"][number] = {
    ...connection(),
    institutionName: "Chase",
    synchronizedAccountIds: ["provider-checking-reissued"],
    accountMappings: {
      "provider-checking-reissued": {
        accountId: "cash",
        startDate: "2026-10-01",
      },
    },
    accounts: [
      {
        accountId: "provider-checking-reissued",
        persistentAccountId: "persistent-checking",
        name: "Chase checking",
        officialName: null,
        mask: "1234",
        type: "depository",
        subtype: "checking",
        currentBalance: 93,
        availableBalance: 93,
        currency: "USD",
      },
    ],
  };
  const shell = await renderShell({
    seedCommands: [
      {
        type: "account.add",
        id: "add-cash",
        accountId: "cash",
        name: "Checking",
        kind: "cash",
        date: "2026-10-01",
        openingBalance: 10000,
      },
    ],
    overview: () => readyOverview({ connections: [bank] }),
  });
  await shell.user.click(screen.getByRole("button", { name: "Banks" }));
  const accounts = screen.getByRole("list", {
    name: "Chase accounts in your budget",
  });
  const row = within(accounts).getByRole("listitem");
  expect(within(row).getByText("Checking")).toBeTruthy();
  expect(within(row).getByText("$93.00")).toBeTruthy();
  expect(within(row).queryByText("Not shared")).toBeNull();
  expect(screen.queryByText(/not added/)).toBeNull();
  await shell.user.click(screen.getByRole("button", { name: "Chase options" }));
  const menu = await screen.findByRole("menu");
  expect(within(menu).queryByText(/^(Add|Review) 1 account/)).toBeNull();
  expect(within(menu).getByText("Choose shared accounts")).toBeTruthy();
});

async function openDiscover(
  user: Awaited<ReturnType<typeof renderShell>>["user"],
  action: RegExp,
  title = "Add Discover to your budget",
) {
  await user.click(screen.getByRole("button", { name: "Banks" }));
  await user.click(screen.getByRole("button", { name: "Discover options" }));
  await user.click(await screen.findByRole("menuitem", { name: action }));
  return screen.findByRole("dialog", { name: title });
}

test("a fresh bank connection can recover the existing account after Item permission is revoked", async () => {
  const account = {
    ...connection().accounts[0]!,
    accountId: "old-checking",
    name: "Discover checking",
    type: "depository",
    subtype: "checking",
    currentBalance: 1000,
    availableBalance: 1000,
  };
  const revoked: State["connections"][number] = {
    ...connection(),
    status: "revoked",
    institutionName: "Previous Discover",
    accounts: [account],
    accountMappings: {
      "old-checking": { accountId: "checking", startDate: "2026-10-01" },
    },
    synchronizedAccountIds: ["old-checking"],
  };
  const replacement: State["connections"][number] = {
    ...connection(),
    id: "replacement",
    itemId: "replacement-item",
    accounts: [{ ...account, accountId: "new-checking" }],
    synchronizedAccountIds: ["new-checking"],
  };
  const setup =
    vi.fn<(input: RouterInputs["budget"]["setupBankAccounts"]) => void>();
  const shell = await renderShell({
    overview: () => readyOverview({ connections: [revoked, replacement] }),
    setupBankAccounts: (input, server) => {
      setup(input);
      return {
        revision: server.revision,
        changeSet: null,
        rebased: false,
        accountIds: ["checking"],
      };
    },
  });
  const dialog = await openDiscover(
    shell.user,
    /^Add 1 account/,
    "Set up Discover accounts",
  );
  const existing = within(dialog).getByRole("combobox", { name: "Link to" });
  await shell.user.click(existing);
  expect(screen.getByRole("option", { name: "Checking" })).toBeTruthy();
  await shell.user.keyboard("{Escape}");
  expect(existing.textContent).toBe("Checking");
  expect(within(dialog).queryByLabelText("Import from")).toBeNull();
  const add = within(dialog).getByRole("button", { name: "Add accounts" });
  await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
  await shell.user.click(add);
  await waitFor(() => expect(setup).toHaveBeenCalledOnce());
  expect(setup.mock.calls[0]![0].connectionId).toBe("replacement");
  expect(setup.mock.calls[0]![0].accounts).toEqual([
    {
      providerAccountId: "new-checking",
      name: "Discover checking",
      existingAccountId: "checking",
      expectedBalance: 1000,
    },
  ]);
  expect(shell.execute).not.toHaveBeenCalled();
});

test("a loan with no bank balance offers setup and asks for confirmed lender terms", async () => {
  const bank = connection();
  const setup =
    vi.fn<(input: RouterInputs["budget"]["setupBankAccounts"]) => void>();
  const shell = await renderShell({
    overview: () => readyOverview({ connections: [bank] }),
    setupBankAccounts: (input, server) => {
      setup(input);
      return {
        ...server.execute("owner", {
          clientId: "setup",
          baseRevision: input.expectedRevision,
          command: {
            type: "loan.add",
            id: input.operationId,
            loanId: "new-loan",
            categoryId: "loan-payment",
            name: input.accounts[0]!.name,
            ...input.accounts[0]!.loan!,
            effectiveDate: "2026-10-20",
          },
        }),
        accountIds: ["new-loan"],
      };
    },
  });
  const dialog = await openDiscover(shell.user, /^Add 1 account/);
  expect(within(dialog).getByText(/hasn’t provided a balance/)).toBeTruthy();
  await shell.user.type(
    within(dialog).getByRole("textbox", { name: "Current principal owed" }),
    "8201.13",
  );
  await shell.user.type(
    within(dialog).getByRole("textbox", { name: "APR" }),
    "10.99",
  );
  await shell.user.type(
    within(dialog).getByRole("textbox", {
      name: "Required monthly payment",
    }),
    "498.48",
  );
  const add = within(dialog).getByRole("button", { name: "Add accounts" });
  await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
  await shell.user.click(add);
  await waitFor(() => expect(setup).toHaveBeenCalledOnce());
  expect(setup.mock.calls[0]![0].accounts).toEqual([
    {
      providerAccountId: "loan",
      name: "Discover personal loan",
      expectedBalance: null,
      loan: {
        principal: 820_113,
        annualRateBps: 1_099,
        minimumPayment: 49_848,
        variable: false,
      },
    },
  ]);
});

test("an account missing required bank data has a review action that explains what is missing", async () => {
  const bank = connection();
  bank.accounts[0]!.type = "credit";
  bank.accounts[0]!.subtype = "credit card";
  bank.accounts[0]!.name = "Discover card";
  const shell = await renderShell({
    overview: () => readyOverview({ connections: [bank] }),
  });
  const dialog = await openDiscover(shell.user, /^Review 1 account/);
  await shell.user.click(
    within(dialog).getByRole("button", {
      name: /1 account can’t be added yet/,
    }),
  );
  expect(
    within(dialog).getByText("The bank hasn’t provided a current balance yet."),
  ).toBeTruthy();
});

test("a loan balance arriving during setup replaces the missing balance field", async () => {
  let bank = connection();
  const refresh = deferred();
  const shell = await renderShell({
    overview: () => readyOverview({ connections: [bank] }),
    sync: async (server) => {
      await refresh.promise;
      bank = {
        ...bank,
        accounts: bank.accounts.map((account) => ({
          ...account,
          currentBalance: 123.45,
        })),
      };
      return {
        imported: 0,
        updated: 0,
        revision: server.revision,
        changeSet: null,
        rebased: false,
      };
    },
  });
  const dialog = await openDiscover(shell.user, /^Add 1 account/);
  const principal = () =>
    within(dialog).getByRole<HTMLInputElement>("textbox", {
      name: "Current principal owed",
    });
  expect(principal().value).toBe("");
  expect(principal().readOnly).toBe(false);
  refresh.resolve();
  await within(dialog).findByText(
    "Confirm the APR and required payment with your lender.",
  );
  expect(principal().value).toBe("123.45");
  expect(principal().readOnly).toBe(true);
});

// Checking is ready to add; savings is still preparing at the bank.
function partlyPreparedBank(): State["connections"][number] {
  const account = {
    ...connection().accounts[0]!,
    type: "depository",
    subtype: "checking",
    currentBalance: 250,
    availableBalance: 250,
  };
  return {
    ...connection(),
    synchronizedAccountIds: ["checking"],
    accounts: [
      { ...account, accountId: "checking", name: "Discover checking" },
      { ...account, accountId: "savings", name: "Discover savings" },
    ],
  };
}

test("direct account setup retries a lost response with the same operation and balances", async () => {
  const bank = partlyPreparedBank();
  const attempts: RouterInputs["budget"]["setupBankAccounts"][] = [];
  const serve = componentFetch(new FakeServer(budgetFixture()), "owner", {
    "budget.setupBankAccounts": (input, server) => {
      attempts.push(input);
      return {
        revision: server.revision,
        changeSet: null,
        rebased: false,
        accountIds: ["checking"],
      };
    },
  });
  const fetch: typeof globalThis.fetch = async (address, init) => {
    const response = await serve(address, init);
    if (attempts.length === 1) throw new TypeError("Response lost");
    return response;
  };
  vi.stubGlobal("fetch", fetch);
  const onSaved = vi.fn();
  const { result } = renderHook(
    () =>
      useBankAccountSetupForm({
        state: { connections: [bank], view: null },
        connection: bank,
        updated: true,
        onSaved,
        runOnServer: async (_id, send) => {
          await send(1);
        },
      }),
    { wrapper: TRPCReactProvider },
  );
  await act(() => result.current.submit());
  expect(result.current.error).toContain("Response lost");
  expect(onSaved).not.toHaveBeenCalled();
  await act(() => result.current.submit());
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(1);
});

// Answers each bank update when the test lets it finish.
function bankChecks() {
  const checks: ReturnType<typeof deferred>[] = [];
  return {
    checks,
    sync: async (server: { revision: number }) => {
      const check = deferred();
      checks.push(check);
      await check.promise;
      return {
        imported: 0,
        updated: 0,
        revision: server.revision,
        changeSet: null,
        rebased: false as const,
      };
    },
  };
}

// Opens setup from the Banks panel and finishes its first bank update on a
// clock the test moves, so the test can reach the next automatic check.
async function openSetup(
  user: Awaited<ReturnType<typeof renderShell>>["user"],
  checks: ReturnType<typeof bankChecks>["checks"],
) {
  const dialog = await openDiscover(user, /^Add /);
  await waitFor(() => expect(checks).toHaveLength(1));
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout"],
    now: new Date("2026-10-20T19:00:00Z"),
  });
  checks[0]!.resolve();
  const add = within(dialog).getByRole("button", { name: "Add accounts" });
  await vi.waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
  expect(
    within(dialog).getByText(/Some accounts are still preparing/),
  ).toBeTruthy();
  return { dialog, add };
}

test("a refused save's error stays while the bank keeps preparing other accounts", async () => {
  const bank = partlyPreparedBank();
  const { checks, sync } = bankChecks();
  const shell = await renderShell({
    overview: () => readyOverview({ connections: [bank] }),
    sync,
    setupBankAccounts: () => {
      throw new SyncError("rejected", "Your bank changed these accounts.");
    },
  });
  const { dialog, add } = await openSetup(shell.user, checks);
  fireEvent.click(add);
  await vi.waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
  expect(
    within(dialog).getByText("Your bank changed these accounts."),
  ).toBeTruthy();

  // The timer starts the check. The batched request arrives on a later tick.
  await vi.advanceTimersByTimeAsync(30_000);
  await vi.waitFor(() => expect(checks).toHaveLength(2));
  expect(add).toHaveProperty("disabled", true);
  checks[1]!.resolve();
  await vi.waitFor(() => expect(add).toHaveProperty("disabled", false));
  expect(
    within(dialog).getByText("Your bank changed these accounts."),
  ).toBeTruthy();
});

test("checking the bank again in the background leaves the ready accounts editable", async () => {
  const bank = partlyPreparedBank();
  const { checks, sync } = bankChecks();
  const shell = await renderShell({
    overview: () => readyOverview({ connections: [bank] }),
    sync,
  });
  const { dialog, add } = await openSetup(shell.user, checks);
  const name = () =>
    within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Name" });

  await vi.advanceTimersByTimeAsync(30_000);
  await vi.waitFor(() => expect(checks).toHaveLength(2));
  expect(add).toHaveProperty("disabled", true);
  expect(name().disabled).toBe(false);
  expect(name().readOnly).toBe(false);
  fireEvent.change(name(), { target: { value: "Household checking" } });
  expect(name().value).toBe("Household checking");
  expect(
    within(dialog).getByText(/Some accounts are still preparing/),
  ).toBeTruthy();
  checks[1]!.resolve();
  await vi.waitFor(() => expect(add).toHaveProperty("disabled", false));
  expect(name().value).toBe("Household checking");
});

test("a failed bank update's attention popover shows the connection's error", async () => {
  const bank = connection();
  bank.error =
    "Bank update failed. Reconnect or try again; previous records were preserved. (Plaid request id: req-7f3a)";
  const shell = await renderShell({
    overview: () => readyOverview({ connections: [bank] }),
  });
  await shell.user.click(screen.getByRole("button", { name: "Banks" }));
  await shell.user.click(
    screen.getByRole("button", { name: "Why Discover needs attention" }),
  );
  expect(
    await screen.findByText(/\(Plaid request id: req-7f3a\)/),
  ).toBeTruthy();
});
