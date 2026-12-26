import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vitest";
import { Field, FieldError, FormError } from "~/components/ui/field";
import { TextInput } from "~/components/ui/text-input";

function PayeeField({ hint, error }: { hint?: string; error?: string }) {
  const [value, setValue] = useState("");
  return (
    <Field label="Payee" hint={hint} error={error}>
      <TextInput value={value} onChange={setValue} />
    </Field>
  );
}

test("the label names the input, and clicking it leaves the input alone", async () => {
  const user = userEvent.setup();
  render(<PayeeField />);

  await user.click(screen.getByText("Payee"));

  expect(document.activeElement).not.toBe(
    screen.getByRole("textbox", { name: "Payee" }),
  );
});

test("the hint and the error describe the input, and the error marks it invalid", () => {
  render(
    <PayeeField
      hint="Shown on the statement."
      error="Keep it under 200 letters."
    />,
  );

  const input = screen.getByRole("textbox", {
    name: "Payee",
    description: "Keep it under 200 letters. Shown on the statement.",
  });
  expect(input.getAttribute("aria-invalid")).toBe("true");
});

test("a field's error waits to be read at the field; it is not announced", () => {
  render(<PayeeField error="Keep it under 200 letters." />);

  const error = screen.getByText("Keep it under 200 letters.");
  expect(
    error.closest('[aria-live="polite"], [aria-live="assertive"]'),
  ).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

test("the form's error is announced as it appears", () => {
  render(<FormError>You’re offline. Try again in a moment.</FormError>);

  expect(screen.getByRole("alert").textContent).toBe(
    "You’re offline. Try again in a moment.",
  );
});

test("text before and after the value shows in the well and leaves the name alone", () => {
  render(
    <Field label="Interest rate">
      <TextInput
        value="6.5"
        onChange={() => undefined}
        prefix="APR"
        suffix="%"
        inputMode="decimal"
        placeholder="0"
      />
    </Field>,
  );

  const input = screen.getByRole("textbox", { name: "Interest rate" });
  expect(input.getAttribute("inputmode")).toBe("decimal");
  expect(input.getAttribute("placeholder")).toBe("0");
  expect(screen.getByText("APR")).toBeTruthy();
  expect(screen.getByText("%")).toBeTruthy();
});

test("a control that isn't a ui input names its field by the field's id", () => {
  render(
    <Field id="due" label="Due on" error="Choose a date in October or later.">
      <input id="due" aria-describedby="due-error" />
    </Field>,
  );

  expect(
    screen.getByRole("textbox", {
      name: "Due on",
      description: "Choose a date in October or later.",
    }),
  ).toBeTruthy();
});

test("one error shown for two fields marks both invalid and describes both", () => {
  render(
    <>
      <Field label="Outflow" sharedErrorId="amount-error">
        <TextInput value="" onChange={() => undefined} />
      </Field>
      <Field label="Inflow" sharedErrorId="amount-error">
        <TextInput value="" onChange={() => undefined} />
      </Field>
      <FieldError id="amount-error">Enter an outflow or an inflow.</FieldError>
    </>,
  );

  for (const name of ["Outflow", "Inflow"]) {
    const input = screen.getByRole("textbox", {
      name,
      description: "Enter an outflow or an inflow.",
    });
    expect(input.getAttribute("aria-invalid")).toBe("true");
  }
});

test("a password field identifies itself to password managers", () => {
  render(
    <Field label="New password">
      <TextInput
        type="password"
        autoComplete="new-password"
        value=""
        onChange={() => undefined}
      />
    </Field>,
  );
  const input = screen.getByLabelText<HTMLInputElement>("New password");
  expect(input.type).toBe("password");
  expect(input.autocomplete).toBe("new-password");
});

test("the browser may fill a field that asks for it, and no other", () => {
  render(
    <>
      <Field label="Your name">
        <TextInput autoComplete="name" value="" onChange={() => undefined} />
      </Field>
      <Field label="Category">
        <TextInput value="" onChange={() => undefined} />
      </Field>
    </>,
  );

  const name = screen.getByRole("textbox", { name: "Your name" });
  const category = screen.getByRole("textbox", { name: "Category" });
  expect(name.getAttribute("autocomplete")).toBe("name");
  expect(name.hasAttribute("data-1p-ignore")).toBe(false);
  expect(category.getAttribute("autocomplete")).toBe("off");
  expect(category.hasAttribute("data-1p-ignore")).toBe(true);
});
