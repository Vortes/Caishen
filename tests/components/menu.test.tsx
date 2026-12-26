import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { Menu, MenuItem } from "~/components/ui/menu";
import { SurfaceProvider } from "~/components/ui/surface";

// The themed root the shell passes to the provider.
function themedRoot() {
  const root = document.createElement("div");
  document.body.append(root);
  return root;
}

test("only an enabled item runs its action and closes the menu", async () => {
  const user = userEvent.setup();
  const recover = vi.fn();
  const logOut = vi.fn();
  render(
    <SurfaceProvider container={themedRoot()}>
      <Menu label="Profile" trigger={<button>Household</button>}>
        <MenuItem title="Choose shared accounts" disabled onSelect={recover} />
        <MenuItem title="Log out" onSelect={logOut} />
      </Menu>
    </SurfaceProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Household" }));
  const disabled = screen.getByRole("menuitem", {
    name: "Choose shared accounts",
  });
  expect(disabled.getAttribute("aria-disabled")).toBe("true");
  await user.click(disabled);
  expect(recover).not.toHaveBeenCalled();

  await user.click(screen.getByRole("menuitem", { name: "Log out" }));

  expect(logOut).toHaveBeenCalledOnce();
  expect(screen.queryByRole("menu", { name: "Profile" })).toBeNull();
});

test("a link item navigates to its href", async () => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  render(
    <SurfaceProvider container={themedRoot()}>
      <Menu label="Profile" trigger={<button>Household</button>}>
        <MenuItem
          title="Settings"
          href="/settings/profile"
          onNavigate={navigate}
        />
      </Menu>
    </SurfaceProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Household" }));
  await user.click(screen.getByRole("menuitem", { name: "Settings" }));

  expect(navigate).toHaveBeenCalledExactlyOnceWith("/settings/profile");
  expect(screen.queryByRole("menu", { name: "Profile" })).toBeNull();
});

// Refuses the change it is asked for, as Categorize does when a row is gone.
function RefusingMenu() {
  const [error, setError] = useState("");
  return (
    <Menu
      label="Categorize transactions"
      trigger={<button>Categorize</button>}
      error={error}
    >
      <MenuItem
        title="Groceries"
        onSelect={(event) => {
          event.preventDefault();
          setError("Two transactions changed elsewhere.");
        }}
      />
    </Menu>
  );
}

test("an item that prevents the default keeps the menu open and shows the error line", async () => {
  const user = userEvent.setup();
  render(
    <SurfaceProvider container={themedRoot()}>
      <RefusingMenu />
    </SurfaceProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Categorize" }));
  await user.click(screen.getByRole("menuitem", { name: "Groceries" }));

  const menu = screen.getByRole("menu", { name: "Categorize transactions" });
  expect(within(menu).getByRole("alert").textContent).toBe(
    "Two transactions changed elsewhere.",
  );
});
