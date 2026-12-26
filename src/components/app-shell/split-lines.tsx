"use client";

import grid from "~/components/ui/register.module.css";

import { CircleAlertIcon, PlusIcon, XIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Button } from "~/components/ui/button";
import { IconButton } from "~/components/ui/icon-button";
import { money } from "./model";
import styles from "./transaction-entry.module.css";

// A split's parts every register's editor shares. Each register lays its
// lines out on its own columns; the lines, their remove buttons, and the
// footer below them read the same in all of them.

/** What the lines leave of the total: still to split, or split past it. */
function remainingLabel(remaining: number, total: number) {
  return remaining === 0 || Math.sign(remaining) === Math.sign(total)
    ? `Remaining ${money(Math.abs(remaining))}`
    : `Over by ${money(Math.abs(remaining))}`;
}

export function SplitLines({ children }: { children: ReactNode }) {
  return (
    <div role="group" aria-label="Split" className={styles.lines}>
      {children}
    </div>
  );
}

export function SplitLine({
  number,
  onRemove,
  children,
}: {
  number: number;
  onRemove: () => void;
  children: ReactNode;
}) {
  return (
    <div className={`${grid.columns} ${styles.entryRow} ${styles.lineRow}`}>
      {children}
      <div className={styles.removeLine} data-column="status">
        <IconButton
          label={`Remove line ${number}`}
          size="sm"
          onClick={onRemove}
        >
          <XIcon aria-hidden />
        </IconButton>
      </div>
    </div>
  );
}

/**
 * Add line under the categories, and what the lines leave of the total
 * under the amounts. `leading` holds the columns before Category and
 * `between` the ones after it, up to the remainder's; `column` names the
 * amount column the remainder sits under, when it's one column.
 */
export function SplitFooter({
  leading,
  between,
  addRef,
  onAdd,
  remainingRef,
  remaining,
  total,
  error,
  column,
}: {
  leading: ReactNode;
  between?: ReactNode;
  addRef?: Ref<HTMLButtonElement>;
  onAdd: () => void;
  remainingRef?: Ref<HTMLDivElement>;
  remaining: number;
  total: number;
  error?: string;
  column?: string;
}) {
  return (
    <div className={`${grid.columns} ${styles.splitFooter}`}>
      {leading}
      <div data-column="category">
        <Button ref={addRef} variant="quiet" size="sm" onClick={onAdd}>
          <PlusIcon aria-hidden />
          Add line
        </Button>
      </div>
      {between}
      <div
        ref={remainingRef}
        tabIndex={-1}
        className={styles.remaining}
        data-column={column}
        data-unsplit={remaining ? "" : undefined}
        aria-live="polite"
      >
        <p>{remainingLabel(remaining, total)}</p>
        {error && (
          <p className={styles.formError}>
            <CircleAlertIcon size={13} aria-hidden />
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
