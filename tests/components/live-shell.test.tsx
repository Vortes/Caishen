import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { TRPCError } from "@trpc/server";
import * as clerk from "@clerk/nextjs";
import { useSyncExternalStore } from "react";
import { expect, test, vi } from "vitest";
import { ZodError } from "zod";
import { SyncError } from "~/components/sync/transport";
import type { BudgetScript } from "~/components/sync/startup";
import { CLIENT_FORMAT } from "~/domain/client-format";
import { bookToRows } from "~/domain/rows";
import { assignedAmount, assignedField } from "./assignment-controls";
import { controlClock, pass } from "./clock";
import {
  budgetFixture,
  deferred,
  findToast,
  refocus,
  renderShell,
  waitForSaves,
} from "./shell-harness";

test.each([false, true])(
  "a remembered budget stays hidden while Clerk loads and after sign-out (signed in at launch: %s)",
  async (signedInAtLaunch) => {
    const auth = vi.mocked(vi.spyOn(clerk, "useAuth"), { partial: true });
    const subscribers = new Set<() => void>();
    let loaded = false;
    auth.mockImplementation(function useAuth() {
      const isLoaded = useSyncExternalStore(
        (notify) => {
          subscribers.add(notify);
          return () => subscribers.delete(notify);
        },
        () => loaded,
      );
      return isLoaded
        ? { isLoaded: true, isSignedIn: false, userId: null }
        : { isLoaded: false };
    });
    // The initial document has already read this browser's saved budget.
    const script: BudgetScript = document.createElement("script");
    script.id = "budget-start";
    script.budget = {
      userId: "owner",
      current: { revision: 0, rows: bookToRows(budgetFixture()) },
      responses: new Map(),
    };
    document.head.append(script);
    try {
      const shell = await renderShell({ plan: false, signedInAtLaunch });
      expect(screen.queryAllByText("Gifts")).toHaveLength(0);
      expect(screen.queryAllByText("$100.00")).toHaveLength(0);
      if (signedInAtLaunch) {
        expect(screen.getByRole("status").textContent).toBe(
          "Opening your budget…",
        );
        expect(screen.getByText("Ready to Assign")).toBeTruthy();
        expect(screen.queryByRole("main", { name: "Sign in" })).toBeNull();
      } else {
        expect(screen.getByRole("main", { name: "Sign in" })).toBeTruthy();
        expect(screen.queryAllByText("Plan")).toHaveLength(0);
      }

      act(() => {
        loaded = true;
        for (const notify of subscribers) notify();
      });
      const expectSignedOut = () => {
        expect(screen.getByRole("main", { name: "Sign in" })).toBeTruthy();
        expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
        expect(screen.queryAllByText("Plan")).toHaveLength(0);
        expect(screen.queryAllByText("Gifts")).toHaveLength(0);
        expect(screen.queryAllByText("$100.00")).toHaveLength(0);
      };
      expectSignedOut();
      await shell.reload();
      expectSignedOut();
    } finally {
      script.remove();
    }
  },
);

test("the sign-in fallback follows connection changes while Clerk loads", async () => {
  const auth = vi.mocked(vi.spyOn(clerk, "useAuth"), { partial: true });
  auth.mockReturnValue({ isLoaded: false });
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  await renderShell({ plan: false });
  const login = within(screen.getByRole("main", { name: "Sign in" }));
  expect(login.getByRole("status").textContent).toBe("Loading sign-in…");

  online.mockReturnValue(false);
  fireEvent(window, new Event("offline"));
  expect(login.getByRole("link", { name: /Reload/ })).toBeTruthy();

  online.mockReturnValue(true);
  fireEvent(window, new Event("online"));
  expect(login.getByRole("status").textContent).toBe("Loading sign-in…");
});

test("an Assigned edit shows at once and saves the month's total", async () => {
  const gate = deferred();
  const shell = await renderShell({
    execute: async (input, server) => {
      await gate.promise;
      return server.execute("owner", input);
    },
  });
  await shell.user.click(assignedAmount());
  await shell.user.clear(assignedField());
  await shell.user.type(assignedField(), "150{Enter}");

  // The editor closes and the plan shows the total before the server answers.
  expect(assignedAmount().getAttribute("aria-label")).toMatch(
    /^\$150\.00 assigned/,
  );

  gate.resolve();
  const toast = await findToast("Gifts now has $150.00 assigned");
  expect(within(toast).getByRole("button", { name: "Undo" })).toBeTruthy();
  await shell.reload();
  expect(assignedAmount().textContent).toBe("$150.00");
});

const assignedLabel = () => assignedAmount().getAttribute("aria-label");

async function assign(
  user: Awaited<ReturnType<typeof renderShell>>["user"],
  total: string,
) {
  await user.click(assignedAmount());
  await user.clear(assignedField());
  await user.type(assignedField(), `${total}{Enter}`);
}

test("switching months shows the next month at once, without asking the server", async () => {
  const shell = await renderShell();
  await waitFor(() => expect(shell.overview).toHaveBeenCalled());
  const overviews = shell.overview.mock.calls.length;
  const pulls = shell.server.pulls.length;
  await shell.user.click(screen.getByRole("button", { name: "Next month" }));
  expect(screen.getByText("November 2026")).toBeTruthy();
  expect(assignedLabel()).toMatch(/^\$0\.00 assigned/);
  expect(screen.queryByRole("status")).toBeNull();
  await shell.user.click(
    screen.getByRole("button", { name: "Previous month" }),
  );
  expect(assignedLabel()).toMatch(/^\$100\.00 assigned/);
  expect(shell.server.pulls.length).toBe(pulls);
  expect(shell.overview).toHaveBeenCalledTimes(overviews);
});

test("undo and redo apply silently at once, from the toast or the keyboard, for changes made in this visit", async () => {
  const shell = await renderShell();
  // Changes saved before this visit can't be undone here.
  await shell.user.keyboard("{Meta>}z{/Meta}");
  expect(shell.execute).not.toHaveBeenCalled();

  await assign(shell.user, "150");
  const toast = await findToast("Gifts now has $150.00 assigned");
  await shell.user.click(within(toast).getByRole("button", { name: "Undo" }));
  expect(assignedLabel()).toMatch(/^\$100\.00 assigned/);
  await waitForSaves();
  expect(
    screen.getByRole("region", { name: "Notifications" }).textContent,
  ).toBe("");

  await shell.user.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
  expect(assignedLabel()).toMatch(/^\$150\.00 assigned/);
  await waitForSaves();
  expect(
    screen.getByRole("region", { name: "Notifications" }).textContent,
  ).toBe("");
  await shell.user.keyboard("{Meta>}z{/Meta}");
  expect(assignedLabel()).toMatch(/^\$100\.00 assigned/);
  await waitForSaves();
  expect(
    screen.getByRole("region", { name: "Notifications" }).textContent,
  ).toBe("");
  await shell.reload();
  expect(assignedAmount().textContent).toBe("$100.00");
  expect(screen.getByText("$900.00")).toBeTruthy();
});

test("a change the server refuses comes off the screen with the server's reason", async () => {
  const shell = await renderShell({
    execute: (input, server) => {
      if (input.command.type === "assign.set")
        throw new SyncError(
          "conflict",
          "Your partner changed this budget at the same time. Review it and try again.",
          server.revision,
        );
      return server.execute("owner", input);
    },
  });
  await assign(shell.user, "150");
  const toast = await findToast(
    "Your partner changed this budget at the same time. Review it and try again.",
  );
  expect(toast.getAttribute("role")).toBe("alert");
  expect(assignedLabel()).toMatch(/^\$100\.00 assigned/);
  // Nothing is left to undo.
  await shell.user.keyboard("{Meta>}z{/Meta}");
  expect(shell.execute).toHaveBeenCalledTimes(1);
});

test("a change the server can't read comes off the screen and isn't sent again", async () => {
  controlClock();
  const shell = await renderShell({
    execute: () => {
      throw new TRPCError({
        code: "BAD_REQUEST",
        cause: new ZodError([
          {
            code: "invalid_type",
            expected: "number",
            received: "string",
            path: ["command", "amount"],
            message: "Expected number, received string",
          },
        ]),
      });
    },
  });
  await assign(shell.user, "150");
  const toast = await findToast(
    "Caishen couldn’t read this change, so it wasn’t saved.",
  );
  expect(toast.getAttribute("role")).toBe("alert");
  expect(assignedLabel()).toMatch(/^\$100\.00 assigned/);
  // A save that fails for a passing reason is tried again within seconds.
  await pass(60_000);
  expect(shell.execute).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/^Saving paused/)).toBeNull();
});

test("signing out elsewhere hides Plan, stops saving, and still warns before losing an edit", async () => {
  controlClock();
  // Clerk has no session left to renew.
  vi.spyOn(clerk.useClerk().session!, "getToken").mockResolvedValue(null);
  const shell = await renderShell({
    execute: () => {
      throw new TRPCError({ code: "UNAUTHORIZED" });
    },
  });
  await assign(shell.user, "150");
  const signIn = await screen.findByRole("link", { name: "Sign in" });
  expect(signIn.getAttribute("href")).toBe("/sign-in?redirect_url=/app");
  expect(screen.queryAllByText("Plan")).toHaveLength(0);
  expect(screen.queryAllByText("$150.00")).toHaveLength(0);
  expect(
    screen.queryByRole("navigation", { name: "Budget navigation" }),
  ).toBeNull();
  // Following the sign-in link would discard the edit that failed to save.
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  await pass(60_000);
  expect(shell.execute).toHaveBeenCalledTimes(1);
});

test("while the server can't be reached, changes stay on screen, leaving warns, and saving resumes on Try again", async () => {
  let online = false;
  const shell = await renderShell({
    execute: (input, server) => {
      if (!online) throw new Error("Network unavailable");
      return server.execute("owner", input);
    },
  });
  await assign(shell.user, "150");
  const paused = await findToast(/^Saving paused/, { timeout: 6_000 });
  expect(paused.getAttribute("role")).toBe("alert");
  expect(within(paused).queryByRole("button", { name: "Dismiss" })).toBeNull();
  expect(assignedLabel()).toMatch(/^\$150\.00 assigned/);
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);

  online = true;
  await shell.user.click(
    within(paused).getByRole("button", { name: "Try again" }),
  );
  await findToast("Gifts now has $150.00 assigned");
  expect(screen.queryByText(/^Saving paused/)).toBeNull();
  const after = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
  await shell.reload();
  expect(assignedAmount().textContent).toBe("$150.00");
  expect(screen.getByText("$850.00")).toBeTruthy();
});

test("changes made elsewhere show when the window regains focus", async () => {
  const shell = await renderShell();
  shell.server.act("owner", {
    type: "assign.set",
    id: "other-tab",
    categoryId: "gifts",
    month: "2026-10",
    amount: 4_000,
  });
  await refocus();
  await waitFor(() => expect(assignedLabel()).toMatch(/^\$40\.00 assigned/));
});

test("a budget that can't refresh says so and catches up on Try again", async () => {
  let reachable = false;
  const shell = await renderShell({
    pull: (input, server) => {
      if (!reachable && input.since !== null)
        throw new Error("Network unavailable");
      return server.pull("owner", input);
    },
  });
  shell.server.act("owner", {
    type: "assign.set",
    id: "other-tab",
    categoryId: "gifts",
    month: "2026-10",
    amount: 4_000,
  });
  await refocus();
  const toast = await findToast(/^Your budget couldn’t refresh/, {
    timeout: 6_000,
  });
  expect(assignedLabel()).toMatch(/^\$100\.00 assigned/);
  reachable = true;
  await shell.user.click(
    within(toast).getByRole("button", { name: "Try again" }),
  );
  await waitFor(() => expect(assignedLabel()).toMatch(/^\$40\.00 assigned/));
  expect(screen.queryByText(/^Your budget couldn’t refresh/)).toBeNull();
});

test("an app older than the server asks for a reload", async () => {
  const shell = await renderShell();
  shell.server.minimumFormat = CLIENT_FORMAT + 1;
  await refocus();
  const toast = await findToast(
    "Caishen has been updated. Reload to keep saving your changes.",
  );
  expect(within(toast).getByRole("button", { name: "Reload" })).toBeTruthy();
});

test("a change made elsewhere to the same amount takes Undo off its toast", async () => {
  const shell = await renderShell();
  await assign(shell.user, "150");
  const toast = await findToast("Gifts now has $150.00 assigned");
  expect(within(toast).getByRole("button", { name: "Undo" })).toBeTruthy();
  shell.server.act("owner", {
    type: "assign.set",
    id: "other-tab",
    categoryId: "gifts",
    month: "2026-10",
    amount: 4_000,
  });
  await refocus();
  await waitFor(() => expect(assignedLabel()).toMatch(/^\$40\.00 assigned/));
  const notifications = screen.getByRole("region", { name: "Notifications" });
  expect(
    within(notifications).queryByRole("button", { name: "Undo" }),
  ).toBeNull();
  await shell.user.keyboard("{Meta>}z{/Meta}");
  expect(shell.execute).toHaveBeenCalledTimes(1);
});
