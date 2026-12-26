"use client";

import { useEffect } from "react";

// Each open editor holds its own suspension of the budget's undo shortcut.
export function useHoldOpen(active: boolean, holdOpen: () => () => void) {
  useEffect(() => (active ? holdOpen() : undefined), [active, holdOpen]);
}
