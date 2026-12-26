"use client";

import { useEffect, useRef } from "react";
import {
  isEditing,
  shortcutDirection,
  type HistoryDirection,
} from "~/components/workspace/history-shortcuts";

// Outside an editor, the browser’s undo could revert the last edited field.
export function useHistoryShortcuts({
  disabled,
  available,
  change,
}: {
  disabled: boolean;
  available: Record<HistoryDirection, boolean>;
  change: (direction: HistoryDirection) => void;
}) {
  const latest = useRef({ disabled, available, change });
  latest.current = { disabled, available, change };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const direction = shortcutDirection(event);
      if (!direction || isEditing(event)) return;
      event.preventDefault();
      const { disabled, available, change } = latest.current;
      if (!disabled && available[direction]) change(direction);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
