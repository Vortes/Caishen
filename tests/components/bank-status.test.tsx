import { screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { State } from "~/components/budget/types";
import { chase as chaseConnection } from "./chase";
import { readyOverview, renderShell } from "./shell-harness";

const today = new Date("2026-10-25T12:00:00Z");

test("a revoked account keeps its budget row and offers re-sharing without a stale bank balance", async () => {
  const bank = {
    ...chase({}),
    unavailableAccountIds: ["provider-checking"],
    revokedAccountIds: ["provider-checking"],
  };
  const shell = await renderShell({
    overview: () =>
      readyOverview({
        connections: [bank],
        services: [{ name: "Plaid", status: "configured", detail: "Ready" }],
      }),
  });
  await shell.user.click(screen.getByRole("button", { name: "Banks" }));
  const banks = screen.getByRole("dialog", { name: "Connected banks" });
  expect(within(banks).getByText("Access revoked at the bank")).toBeTruthy();
  expect(within(banks).queryByText("$1,000.00")).toBeNull();
  expect(
    within(banks).getByRole("button", { name: "Choose shared accounts" }),
  ).toHaveProperty("disabled", false);
  expect(
    within(
      screen.getByRole("navigation", { name: "Budget navigation" }),
    ).getByRole("link", { name: "Checking $1,000.00" }),
  ).toBeTruthy();
  expect(shell.execute).not.toHaveBeenCalled();
});

function chase(health: Partial<State["connections"][number]>) {
  return chaseConnection({
    institutionId: "ins_3",
    lastSyncedAt: new Date("2026-10-24T12:00:00Z"),
    lastAttemptAt: new Date("2026-10-24T12:00:00Z"),
    lastSuccessfulUpdateAt: new Date("2026-10-24T12:00:00Z"),
    ...health,
  });
}

test.each([
  [chase({ status: "login_required" }), "Sign in again", "Reconnect"],
  [
    chase({ status: "pending_disconnect" }),
    "Disconnects in 7 days",
    "Reconnect",
  ],
  [
    chase({
      status: "pending_disconnect",
      consentExpiresAt: new Date("2026-10-30T12:00:00Z"),
    }),
    "Consent expires on Oct 30",
    "Reconnect",
  ],
  [
    chase({ newAccountsAvailable: true }),
    "New accounts available",
    "Choose shared accounts",
  ],
  [chase({ status: "revoked" }), "Access revoked", "Link again"],
])(
  "the Banks panel shows %o as “%s” with the action “%s”",
  async (connection, label, action) => {
    vi.spyOn(Date, "now").mockReturnValue(today.getTime());
    const shell = await renderShell({
      overview: () =>
        readyOverview({
          connections: [connection],
          services: [{ name: "Plaid", status: "configured", detail: "Ready" }],
        }),
    });
    await shell.user.click(screen.getByRole("button", { name: "Banks" }));
    const banks = screen.getByRole("dialog", { name: "Connected banks" });
    expect(within(banks).getByText(label)).toBeTruthy();
    expect(within(banks).getByRole("button", { name: action })).toHaveProperty(
      "disabled",
      false,
    );
  },
);

test("a disconnected status without a timestamp offers only a fresh link", async () => {
  const shell = await renderShell({
    overview: () =>
      readyOverview({
        connections: [
          chase({
            status: "disconnected",
            error: "Old error",
            newAccountsAvailable: true,
          }),
        ],
        services: [{ name: "Plaid", status: "configured", detail: "Ready" }],
      }),
  });
  await shell.user.click(screen.getByRole("button", { name: "Banks" }));
  const banks = within(screen.getByRole("dialog", { name: "Connected banks" }));
  expect(banks.getAllByText("Disconnected")).toHaveLength(2);
  expect(banks.getByRole("button", { name: "Link again" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(banks.queryByRole("button", { name: "Chase options" })).toBeNull();
  expect(
    screen.queryByRole("img", { name: "Connection needs attention" }),
  ).toBeNull();
});

test("the sidebar warns on an account whose bank needs signing in again", async () => {
  const shell = await renderShell({
    overview: () =>
      readyOverview({
        connections: [chase({ status: "login_required" })],
        services: [{ name: "Plaid", status: "configured", detail: "Ready" }],
      }),
  });
  const checking = () =>
    within(
      screen.getByRole("navigation", { name: "Budget navigation" }),
    ).getByRole("link", { name: "Checking $1,000.00" });
  await waitFor(() =>
    expect(
      within(checking()).getByRole("img", {
        name: "Connection needs attention",
      }),
    ).toBeTruthy(),
  );
  expect(shell.execute).not.toHaveBeenCalled();
});
