import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { assignedAmount, assignedField } from "./assignment-controls";
import {
  findToast,
  refocus,
  renderShell,
  sent,
  waitForSaves,
} from "./shell-harness";

test("Enter followed by blur cannot submit an assignment twice", async () => {
  const shell = await renderShell();
  await shell.user.click(assignedAmount());
  await shell.user.clear(assignedField());
  await shell.user.type(assignedField(), "150");
  const input = assignedField();
  act(() => {
    fireEvent.submit(input.closest("form")!);
    fireEvent.blur(input);
  });
  await waitForSaves();
  expect(sent(shell.execute)).toEqual([
    expect.objectContaining({
      type: "assign.set",
      categoryId: "gifts",
      month: "2026-10",
      amount: 15_000,
    }),
  ]);
  await waitFor(() => expect(assignedAmount().textContent).toBe("$150.00"));
  await findToast("Gifts now has $150.00 assigned");
  expect(screen.getByText("$850.00")).toBeTruthy();
  await shell.reload();
  expect(assignedAmount().textContent).toBe("$150.00");
  expect(screen.getByText("$850.00")).toBeTruthy();
});

test("leaving an amount unchanged preserves an assignment changed elsewhere", async () => {
  const shell = await renderShell();
  await shell.user.click(assignedAmount());
  shell.server.act("owner", {
    type: "assign.set",
    id: "other-tab",
    categoryId: "gifts",
    month: "2026-10",
    amount: 13_000,
  });
  await refocus();
  await screen.findByText("$870.00");
  await shell.user.keyboard("{Enter}");
  await waitFor(() => expect(assignedAmount().textContent).toBe("$130.00"));
  await shell.reload();
  expect(assignedAmount().textContent).toBe("$130.00");
});

test("an amount that isn't money stays in the field with what's wrong", async () => {
  const shell = await renderShell();
  await shell.user.click(assignedAmount());
  await shell.user.clear(assignedField());
  await shell.user.type(assignedField(), "lots{Enter}");
  expect(assignedField()).toHaveProperty("value", "lots");
  expect(assignedField().getAttribute("aria-invalid")).toBe("true");
  await shell.user.keyboard("{Escape}");
  expect(assignedAmount().textContent).toBe("$100.00");
  expect(
    screen.queryByRole("textbox", { name: "Assigned amount for Gifts" }),
  ).toBeNull();
  await shell.reload();
  expect(assignedAmount().textContent).toBe("$100.00");
});

test("tabbing away saves an edited assignment", async () => {
  const shell = await renderShell();
  await shell.user.click(assignedAmount());
  await shell.user.clear(assignedField());
  await shell.user.type(assignedField(), "125");
  await shell.user.tab();

  await findToast("Gifts now has $125.00 assigned");
  await waitForSaves();
  await shell.reload();
  expect(assignedAmount().textContent).toBe("$125.00");
});

test("changing month discards an unsaved assignment instead of applying it to the new month", async () => {
  const shell = await renderShell();
  await shell.user.click(assignedAmount());
  await shell.user.clear(assignedField());
  await shell.user.type(assignedField(), "150");
  // Deliver the month change while the field still owns focus. Blur-to-save
  // is covered separately.
  fireEvent.click(screen.getByRole("button", { name: "Next month" }));
  await waitFor(() => expect(assignedAmount().textContent).toBe("$0.00"));
  expect(
    screen.queryByRole("textbox", { name: "Assigned amount for Gifts" }),
  ).toBeNull();
  await shell.reload();
  expect(assignedAmount().textContent).toBe("$0.00");
  await shell.user.click(
    screen.getByRole("button", { name: "Previous month" }),
  );
  expect(assignedAmount().textContent).toBe("$100.00");
  await shell.user.click(screen.getByRole("button", { name: "Next month" }));
  expect(assignedAmount().textContent).toBe("$0.00");
});
