import { act, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderShell, transactionRow } from "./shell-harness";

async function navigate(direction: "back" | "forward") {
  await act(async () => {
    const changed = new Promise<void>((resolve) =>
      window.addEventListener("popstate", () => resolve(), { once: true }),
    );
    window.history[direction]();
    await changed;
  });
}

test("register filter URLs survive reload and browser history without rereading the budget during navigation", async () => {
  const purchase = (payee: string, reviewed: boolean, amount: number) => ({
    type: "transaction.upsert" as const,
    id: payee,
    transactionId: payee,
    accountId: "checking",
    categoryId: "gifts",
    date: "2026-10-10",
    payee,
    amount,
    status: "posted" as const,
    reviewed,
  });
  let pulls = 0;
  const shell = await renderShell({
    pull: (input, server) => {
      pulls++;
      return server.pull("owner", input);
    },
    seedCommands: [
      purchase("Coffee", false, -500),
      purchase("Market", true, -2500),
      purchase("Coffee Roasters", true, -1200),
      purchase("Bakery", false, -800),
    ],
  });
  await shell.user.click(screen.getByRole("link", { name: /^Checking/ }));
  await waitFor(() => expect(shell.overview).toHaveBeenCalledTimes(1));
  const loadedPulls = pulls;
  const expectFilteredRows = () => {
    expect(transactionRow("Coffee")).toBeTruthy();
    for (const payee of ["Market", "Coffee Roasters", "Bakery"])
      expect(
        screen.queryByRole("checkbox", { name: `Select ${payee}` }),
      ).toBeNull();
  };
  await shell.user.click(screen.getByRole("button", { name: /To review/ }));
  expect(new URLSearchParams(window.location.search).get("view")).toBe(
    "review",
  );
  await shell.user.type(
    screen.getByRole("searchbox", { name: "Search Checking" }),
    "Coffee",
  );
  expect(new URLSearchParams(window.location.search).get("q")).toBe("Coffee");
  expectFilteredRows();
  expect(pulls).toBe(loadedPulls);
  expect(shell.overview).toHaveBeenCalledTimes(1);

  await navigate("back");
  expect(
    screen.getByRole("searchbox", { name: "Search Checking" }),
  ).toHaveProperty("value", "");
  for (const payee of ["Market", "Coffee Roasters", "Bakery"])
    expect(transactionRow(payee)).toBeTruthy();
  await navigate("forward");
  expect(
    screen.getByRole("searchbox", { name: "Search Checking" }),
  ).toHaveProperty("value", "Coffee");
  expectFilteredRows();
  await shell.reload();
  expect(
    screen.getByRole("searchbox", { name: "Search Checking" }),
  ).toHaveProperty("value", "Coffee");
  expect(
    screen
      .getByRole("button", { name: /To review/ })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expectFilteredRows();
  await shell.user.click(
    screen.getByRole("button", { name: "Component budget" }),
  );
  await shell.user.click(screen.getByRole("menuitem", { name: "Settings" }));
  await shell.user.click(screen.getByRole("link", { name: "Back to app" }));
  expect(
    screen.getByRole("searchbox", { name: "Search Checking" }),
  ).toHaveProperty("value", "Coffee");
  await shell.user.click(screen.getByRole("link", { name: "Plan" }));
  expect(new URLSearchParams(window.location.search).has("q")).toBe(false);
  expect(new URLSearchParams(window.location.search).has("view")).toBe(false);
});

test("opening an account address restores its register", async () => {
  window.history.replaceState(null, "", "/app/accounts/checking?month=2026-10");
  await renderShell({ plan: false });
  await screen.findByRole("heading", { name: "Checking" });
  expect(
    screen.getByRole("link", { name: /^Checking/, current: "page" }),
  ).toBeTruthy();
});

test("sidebar addresses survive reloading and browser history keeps the selected screen and month", async () => {
  const shell = await renderShell({
    plan: false,
    seedCommands: [
      {
        type: "loan.add",
        id: "add-loan",
        loanId: "student",
        categoryId: "student-payment",
        name: "Student loan",
        principal: 100_000,
        annualRateBps: 500,
        minimumPayment: 5_000,
        variable: false,
        effectiveDate: "2026-10-01",
      },
    ],
  });
  await screen.findByRole("heading", { name: "Plan" });
  await shell.user.click(screen.getByRole("button", { name: "Next month" }));
  for (const [name, pathname, title] of [
    ["All accounts", "/app/accounts", "All accounts"],
    [/^Checking/, "/app/accounts/checking", "Checking"],
    ["Loans", "/app/loans", "Loans"],
    [/^Student loan/, "/app/loans/student", "Loans"],
    ["Reflect", "/app/reflect", "Reflect"],
    ["Plan", "/app", "Plan"],
  ] as const) {
    await shell.user.click(screen.getByRole("link", { name }));
    expect(window.location.pathname).toBe(pathname);
    expect(new URLSearchParams(window.location.search).get("month")).toBe(
      "2026-11",
    );
    await screen.findByRole("heading", { name: title, level: 1 });
    await shell.reload();
    await screen.findByRole("heading", { name: title, level: 1 });
    expect(screen.getByRole("link", { name, current: "page" })).toBeTruthy();
    // Reflect switches reports instead, and a register shows every month.
    if (title === "Plan" || title === "Loans")
      expect(
        screen.getByRole("button", { name: /November 2026, choose a month/ }),
      ).toBeTruthy();
    if (pathname === "/app/loans/student") {
      await shell.user.keyboard("{Escape}");
      expect(window.location.pathname).toBe("/app/loans");
      expect(
        screen.getByRole("link", { name: "Loans", current: "page" }),
      ).toBeTruthy();
      await shell.user.click(
        screen.getByRole("link", { name: /^Student loan/ }),
      );
    }
  }
  await navigate("back");
  await screen.findByRole("heading", { name: "Reflect" });
  await navigate("forward");
  await screen.findByRole("heading", { name: "Plan" });
});

test("settings opens Profile and People at their app addresses and returns to the same budget", async () => {
  const { user } = await renderShell();
  await user.click(screen.getByRole("button", { name: "Component budget" }));
  await user.click(screen.getByRole("menuitem", { name: "Settings" }));
  expect(window.location.pathname).toBe("/app/settings");
  await screen.findByRole("heading", { name: "Profile" });
  expect(screen.getByLabelText("Budget name")).toBeTruthy();

  await user.click(screen.getByRole("link", { name: "People" }));
  expect(window.location.pathname).toBe("/app/settings/people");
  await screen.findByRole("heading", { name: "People" });
  expect(screen.getByRole("button", { name: "Write invitation" })).toBeTruthy();

  await user.click(screen.getByRole("link", { name: "Back to app" }));
  expect(window.location.pathname).toBe("/app");
  await screen.findByRole("heading", { name: "Plan" });
});

test("a failed assistant list can be retried from Profile", async () => {
  window.history.replaceState(null, "", "/app/settings");
  let first = true;
  const { user } = await renderShell({
    plan: false,
    assistants: () => {
      if (first) {
        first = false;
        throw new Error("Offline");
      }
      return [
        {
          id: "assistant",
          name: "My assistant",
          access: "read",
          lastUsedAt: new Date(),
        },
      ];
    },
  });
  expect(
    await screen.findByText("Couldn’t load connected assistants."),
  ).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("My assistant")).toBeTruthy();
  expect(screen.queryByText("Couldn’t load connected assistants.")).toBeNull();
});

test("People checks for an existing invitation before offering to write one", async () => {
  window.history.replaceState(null, "", "/app/settings/people");
  let first = true;
  const { user } = await renderShell({
    plan: false,
    invitation: () => {
      if (first) {
        first = false;
        throw new Error("Offline");
      }
      return {
        email: "friend@example.com",
        expiresAt: new Date("2026-10-26"),
        expired: false,
      };
    },
  });
  expect(
    await screen.findByText("Couldn’t load your invitation."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Write invitation" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Invited friend@example.com")).toBeTruthy();
  expect(screen.queryByText("Couldn’t load your invitation.")).toBeNull();
});

test("settings keeps the return screen and month when reloaded", async () => {
  window.history.replaceState(null, "", "/app/accounts/checking?month=2026-11");
  const shell = await renderShell({ plan: false });
  await screen.findByRole("heading", { name: "Checking" });
  await shell.user.click(
    screen.getByRole("button", { name: "Component budget" }),
  );
  await shell.user.click(screen.getByRole("menuitem", { name: "Settings" }));
  await shell.user.click(screen.getByRole("link", { name: "Appearance" }));
  await shell.reload();
  await screen.findByRole("heading", { name: "Appearance" });
  const back = screen.getByRole("link", { name: "Back to app" });
  expect(back.getAttribute("href")).toBe(
    "/app/accounts/checking?month=2026-11",
  );
  await shell.user.click(back);
  await screen.findByRole("heading", { name: "Checking" });
  await shell.user.click(screen.getByRole("link", { name: "Plan" }));
  expect(
    screen.getByRole("button", { name: /November 2026, choose a month/ }),
  ).toBeTruthy();
});
