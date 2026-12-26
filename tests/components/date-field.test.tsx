import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vitest";
import { DateField } from "~/components/ui/date-field";
import { Field } from "~/components/ui/field";
import { SurfaceProvider } from "~/components/ui/surface";

function BalanceAsOf({
  initial = "",
  error,
  compact,
}: {
  initial?: string;
  error?: string;
  compact?: boolean;
}) {
  const [value, setValue] = useState(initial);
  return (
    <SurfaceProvider container={document.body}>
      <Field label="Balance as of" error={error}>
        <DateField
          value={value}
          onChange={setValue}
          min="2025-01-01"
          max="2026-10-28"
          today="2026-10-30"
          compact={compact}
        />
      </Field>
      <output role="status">{value}</output>
    </SurfaceProvider>
  );
}

test("the field's label names the date and its error describes it", () => {
  render(
    <BalanceAsOf error="Choose a date between your budget start and today." />,
  );

  const date = screen.getByRole("combobox", {
    name: "Balance as of",
    description: "Choose a date between your budget start and today.",
  });
  expect(date.getAttribute("aria-invalid")).toBe("true");
});

test("a month and day are filled out with this year when you leave the field", async () => {
  const user = userEvent.setup();
  render(<BalanceAsOf />);

  const date = screen.getByRole("combobox", { name: "Balance as of" });
  await user.type(date, "10/3");
  await user.tab();

  expect((date as HTMLInputElement).value).toBe("10/03/2026");
  expect(screen.getByRole("status").textContent).toBe("2026-10-03");
});

test("a compact field reads as the short date and is typed as a full one", async () => {
  const user = userEvent.setup();
  render(<BalanceAsOf initial="2026-10-03" compact />);

  expect(screen.getByText("Oct 3")).toBeTruthy();
  const date = screen.getByRole("combobox", { name: "Balance as of" });
  expect((date as HTMLInputElement).value).toBe("10/03/2026");

  await user.clear(date);
  await user.type(date, "10/21");
  await user.tab();

  expect(screen.getByText("Oct 21")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("2026-10-21");
});

test("a two-digit year is filled out to the full year", async () => {
  const user = userEvent.setup();
  render(<BalanceAsOf />);

  const date = screen.getByRole("combobox", { name: "Balance as of" });
  await user.type(date, "3/7/25");
  await user.tab();

  expect((date as HTMLInputElement).value).toBe("03/07/2025");
  expect(screen.getByRole("status").textContent).toBe("2025-03-07");
});

test("a day picked from the calendar becomes the date", async () => {
  const user = userEvent.setup();
  render(<BalanceAsOf initial="2026-10-03" />);

  await user.click(screen.getByRole("combobox", { name: "Balance as of" }));
  await user.click(
    screen.getByRole("button", { name: "Friday, October 16, 2026" }),
  );

  expect(screen.getByRole("status").textContent).toBe("2026-10-16");
  expect(
    screen.getByRole<HTMLInputElement>("combobox", { name: "Balance as of" })
      .value,
  ).toBe("10/16/2026");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("text it can't read stays as typed, and the field says how to fix it", async () => {
  const user = userEvent.setup();
  render(<BalanceAsOf />);

  const date = screen.getByRole("combobox", { name: "Balance as of" });
  await user.type(date, "13/45");
  await user.tab();

  expect((date as HTMLInputElement).value).toBe("13/45");
  expect(
    screen.getByRole("combobox", {
      name: "Balance as of",
      description: "Enter a date, such as 10/30/2026.",
    }),
  ).toBe(date);
  expect(date.getAttribute("aria-invalid")).toBe("true");

  await user.clear(date);
  await user.type(date, "10/13/2026");

  expect(date.getAttribute("aria-invalid")).toBeNull();
  expect(screen.queryByText("Enter a date, such as 10/30/2026.")).toBeNull();
});

test("days after the latest day can't be picked", async () => {
  const user = userEvent.setup();
  render(<BalanceAsOf initial="2026-10-03" />);

  await user.click(screen.getByRole("combobox", { name: "Balance as of" }));
  const tooLate = screen.getByRole("button", {
    name: "Thursday, October 29, 2026",
  });
  await user.click(tooLate);

  expect(tooLate).toHaveProperty("disabled", true);
  expect(screen.getByRole("status").textContent).toBe("2026-10-03");
  await user.click(
    screen.getByRole("button", { name: "Wednesday, October 28, 2026" }),
  );
  expect(screen.getByRole("status").textContent).toBe("2026-10-28");
});
