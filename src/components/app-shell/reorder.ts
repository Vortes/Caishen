import type { KeyboardEvent } from "react";

// Only the visible items move. Hidden groups and sections keep their slots.
export function reorderVisible(items: { id: string }[], order: string[]) {
  const visible = new Set(order);
  let next = 0;
  return items.map(({ id }) => (visible.has(id) ? order[next++]! : id));
}

export function reorderDirection(event: KeyboardEvent) {
  if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown"))
    return;
  event.preventDefault();
  return event.key === "ArrowUp" ? -1 : 1;
}
