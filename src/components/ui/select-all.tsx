"use client";

import { RowCheckbox } from "./row-checkbox";

// Sits in the column header's checkbox gutter, over the rows' checkboxes.
export function SelectAll({
  selection: { selectable, selected },
  onCheck,
}: {
  selection: { selectable: { id: string }[]; selected: { id: string }[] };
  onCheck: (ids: string[], value: boolean) => void;
}) {
  if (!selectable.length) return null;
  const all = selectable.map((item) => item.id);
  return (
    <RowCheckbox
      label="Select all"
      state={
        selected.length === 0
          ? false
          : selected.length === all.length
            ? true
            : "mixed"
      }
      // With anything checked, the box clears the selection.
      onChange={() => onCheck(all, selected.length === 0)}
    />
  );
}
