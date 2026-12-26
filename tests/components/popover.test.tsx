import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { expect, test } from "vitest";
import { Popover } from "~/components/ui/popover";
import { SurfaceProvider } from "~/components/ui/surface";
import surface from "~/components/ui/surface.module.css";
import { Tooltip } from "~/components/ui/tooltip";
import { themedRoot } from "./themed-root";

test("a popover renders its content in the provider's container", async () => {
  const user = userEvent.setup();
  const root = themedRoot();
  render(
    <SurfaceProvider container={root}>
      <Popover label="Choose a month" trigger={<button>March</button>}>
        <p>Months</p>
      </Popover>
    </SurfaceProvider>,
  );

  await user.click(screen.getByRole("button", { name: "March" }));

  const popover = screen.getByRole("dialog", { name: "Choose a month" });
  expect(root.contains(popover)).toBe(true);
});

test("popovers honor the requested arrow and animate only occasional pointer opens", async () => {
  const user = userEvent.setup();
  render(
    <SurfaceProvider container={themedRoot()}>
      <Popover label="Move money" trigger={<button>Move</button>} arrow>
        <p>Form</p>
      </Popover>
      <Popover
        label="Banks"
        trigger={<button>Banks</button>}
        motion="occasional"
      >
        <p>Banks</p>
      </Popover>
    </SurfaceProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Move" }));
  const frequent = screen.getByRole("dialog", { name: "Move money" });
  expect(frequent.querySelector(`.${surface.arrow}`)).not.toBeNull();
  expect(frequent.dataset.motion).toBe("frequent");
  expect(frequent.dataset.instant).toBeDefined();
  await user.keyboard("{Escape}");

  await user.click(screen.getByRole("button", { name: "Banks" }));
  const pointer = screen.getByRole("dialog", { name: "Banks" });
  expect(pointer.querySelector(`.${surface.arrow}`)).toBeNull();
  expect(pointer.dataset.motion).toBe("occasional");
  expect(pointer.dataset.instant).toBeUndefined();
  await user.keyboard("{Escape}");

  screen.getByRole("button", { name: "Banks" }).focus();
  await user.keyboard("{Enter}");
  const keyboard = screen.getByRole("dialog", { name: "Banks" });
  expect(keyboard.dataset.motion).toBe("occasional");
  expect(keyboard.dataset.instant).toBeDefined();
});

// A field whose list opens as it is typed in, as a combobox does.
function TypedField() {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      label="Payees"
      anchor={<input aria-label="Payee" onChange={() => setOpen(true)} />}
      open={open}
      onOpenChange={setOpen}
    >
      <button type="button">Market</button>
    </Popover>
  );
}

test("an anchor popover leaves focus in the input", async () => {
  const user = userEvent.setup();
  render(
    <SurfaceProvider container={themedRoot()}>
      <TypedField />
    </SurfaceProvider>,
  );

  await user.type(screen.getByRole("textbox", { name: "Payee" }), "Ma");

  expect(screen.getByRole("dialog", { name: "Payees" })).toBeDefined();
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Payee" }),
  );
});

test("a popover with autoFocus off moves no focus until its content puts it somewhere", async () => {
  const user = userEvent.setup();
  render(
    <SurfaceProvider container={themedRoot()}>
      <Popover
        label="Choose a month"
        trigger={<button>March</button>}
        autoFocus={false}
      >
        <button type="button">Previous year</button>
        <button type="button">March 2026</button>
      </Popover>
    </SurfaceProvider>,
  );

  await user.click(screen.getByRole("button", { name: "March" }));

  expect(screen.getByRole("dialog", { name: "Choose a month" })).toBeDefined();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "March" }),
  );
});

test("a trigger popover can hang from a separate anchor and still opens from its trigger", async () => {
  const user = userEvent.setup();
  render(
    <SurfaceProvider container={themedRoot()}>
      <div>
        <Popover
          label="Share selected transactions"
          trigger={<button>Share</button>}
          anchor={<button>Selected transactions</button>}
        >
          <button type="button">With partner</button>
        </Popover>
        <button>Outside</button>
      </div>
    </SurfaceProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Share" }));

  expect(
    screen.getByRole("dialog", { name: "Share selected transactions" }),
  ).toBeDefined();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "With partner" }),
  );

  await user.click(
    screen.getByRole("button", { name: "Selected transactions" }),
  );
  expect(
    screen.getByRole("dialog", { name: "Share selected transactions" }),
  ).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Outside" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a trigger with a tooltip opens the popover", async () => {
  const user = userEvent.setup();
  render(
    <SurfaceProvider container={themedRoot()}>
      <Popover
        label="Add a category group"
        trigger={
          <Tooltip label="Add a category group" shortcut="N">
            <button>Add group</button>
          </Tooltip>
        }
      >
        <input aria-label="Name" />
      </Popover>
    </SurfaceProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Add group" }));

  expect(
    screen.getByRole("dialog", { name: "Add a category group" }),
  ).toBeDefined();
});

// Adds a group, then focuses what it added rather than its own button.
function AddGroup() {
  const [open, setOpen] = useState(false);
  const added = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Popover
        label="Add a category group"
        trigger={<button>Add group</button>}
        open={open}
        onOpenChange={setOpen}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          added.current?.focus();
        }}
      >
        <button type="button" onClick={() => setOpen(false)}>
          Save
        </button>
      </Popover>
      <button ref={added}>Bills</button>
    </>
  );
}

test("a popover can send focus somewhere other than its trigger as it closes", async () => {
  const user = userEvent.setup();
  render(
    <SurfaceProvider container={themedRoot()}>
      <AddGroup />
    </SurfaceProvider>,
  );

  await user.click(screen.getByRole("button", { name: "Add group" }));
  await user.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Bills" }),
    ),
  );
});

// A form hung from a field, opened by something other than a button.
function NewCategoryForm() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        New category
      </button>
      <Popover
        label="Add a category"
        anchor={<input aria-label="Category" />}
        open={open}
        onOpenChange={setOpen}
        autoFocus
      >
        <input aria-label="Category name" />
      </Popover>
    </>
  );
}

test("an anchor popover with autoFocus takes focus and closes on Escape", async () => {
  const user = userEvent.setup();
  render(
    <SurfaceProvider container={themedRoot()}>
      <NewCategoryForm />
    </SurfaceProvider>,
  );

  await user.click(screen.getByRole("button", { name: "New category" }));

  expect(screen.getByRole("dialog", { name: "Add a category" })).toBeDefined();
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Category name" }),
  );

  await user.keyboard("{Escape}");

  expect(screen.queryByRole("dialog", { name: "Add a category" })).toBeNull();
});
