import { screen, within } from "@testing-library/react";

const categories = () =>
  within(screen.getByRole("group", { name: "Categories" }));

export function assignedAmount(category = "Gifts") {
  return categories().getByRole("button", {
    name: (name) =>
      name.endsWith(` assigned to ${category}. Edit assigned amount`),
  });
}

export function assignedField(category = "Gifts") {
  return categories().getByRole("textbox", {
    name: `Assigned amount for ${category}`,
  });
}
