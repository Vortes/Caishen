import type { KeyboardEvent } from "react";

export function nextRowIndex(
  key: "ArrowDown" | "ArrowUp",
  index: number,
  count: number,
) {
  return Math.min(
    count - 1,
    Math.max(0, index + (key === "ArrowDown" ? 1 : -1)),
  );
}

// Arrow keys move the selection through the rows of a list, like Linear's j/k.
export function moveSelection(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-row]"),
  ];
  const index = rows.findIndex((row) => row === document.activeElement);
  const next = rows[nextRowIndex(event.key, index, rows.length)];
  if (!next) return;
  event.preventDefault();
  next.focus();
  next.click();
}
