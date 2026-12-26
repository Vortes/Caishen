import * as clerk from "@clerk/nextjs";
import type { UserResource } from "@clerk/nextjs/types";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { toShellData } from "~/components/app-shell/model";
import { ShellDataProvider } from "~/components/app-shell/shell-data";
import { AccountSettings } from "~/components/entry/account-settings";
import { projectBook } from "~/domain/engine";
import { budgetFixture } from "./shell-harness";

function openAccount(overrides: Partial<UserResource>) {
  const session = clerk.useUser();
  if (!session.user) throw new Error("Expected a signed in user");
  vi.spyOn(clerk, "useUser").mockReturnValue({
    ...session,
    user: { ...session.user, ...overrides },
  });
  const data = toShellData({
    view: projectBook(budgetFixture(), "owner", "2026-10"),
    imports: [],
    connections: [],
  });
  render(
    <ShellDataProvider value={data}>
      <AccountSettings />
    </ShellDataProvider>,
  );
  return userEvent.setup();
}

test("a cancelled verification code cannot carry over to a different email address", async () => {
  const user = openAccount({
    createEmailAddress: vi
      .fn()
      .mockImplementation(({ email }: { email: string }) =>
        Promise.resolve({
          emailAddress: email,
          prepareVerification: () => Promise.resolve(),
        }),
      ),
  });
  const send = async (email: string) => {
    await user.click(screen.getByRole("button", { name: "Change email" }));
    const draft = screen.getByLabelText("New email address");
    await user.clear(draft);
    await user.type(draft, email);
    await user.click(
      screen.getByRole("button", { name: "Send verification code" }),
    );
    return screen.findByLabelText("Verification code");
  };
  await user.type(await send("first@example.com"), "123456");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(await send("second@example.com")).toHaveProperty("value", "");
});

test("a failed password change keeps the retry open and clears its error on cancel", async () => {
  const user = openAccount({
    updatePassword: vi.fn().mockRejectedValue(new Error("Incorrect password")),
  });
  const change = () =>
    user.click(screen.getByRole("button", { name: "Change password" }));
  await change();
  await user.type(screen.getByLabelText("Current password"), "old-password");
  await user.type(screen.getByLabelText("New password"), "another-password");
  await change();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Incorrect password",
  );
  expect(screen.getByLabelText("New password")).toHaveProperty(
    "value",
    "another-password",
  );
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await change();
  expect(screen.queryByRole("alert")).toBeNull();
});

async function requestDeletion(remove: UserResource["delete"]) {
  const user = openAccount({ deleteSelfEnabled: true, delete: remove });
  await user.click(screen.getByRole("button", { name: "Delete account…" }));
  await user.type(
    screen.getByLabelText("Type owner@example.com to confirm"),
    "owner@example.com",
  );
  await user.click(
    screen.getByRole("button", { name: "Delete account permanently" }),
  );
  return user;
}

test("cancelling a refused account deletion clears its error before another attempt", async () => {
  const user = await requestDeletion(
    vi.fn().mockRejectedValue(new Error("Not authorized")),
  );
  expect((await screen.findByRole("alert")).textContent).toBe("Not authorized");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "Delete account…" }));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a deleted account still clears onboarding and leaves the app if local budget deletion fails", async () => {
  const assign = vi.fn();
  vi.stubGlobal(
    "window",
    Object.create(window, { location: { value: { assign } } }),
  );
  const databases = vi.fn().mockRejectedValue(new Error("Storage blocked"));
  vi.stubGlobal("indexedDB", { databases });
  vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
  const key = "caishen:onboarding:owner";
  sessionStorage.setItem(key, "profile");
  await requestDeletion(vi.fn().mockResolvedValue(undefined));
  expect(databases).toHaveBeenCalled();
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(assign).toHaveBeenCalledWith("/");
  expect(screen.queryByRole("alert")).toBeNull();
});
