"use client";

import { useState, type KeyboardEvent } from "react";
import { Popover } from "~/components/ui/popover";
import { money, type ActivityEntry, type Category } from "./model";
import { useScrollFade } from "./use-scroll-fade";
import shell from "./shell.module.css";
import planCell from "./plan-cell.module.css";
import styles from "./activity.module.css";

// Opens a transaction in its account's register, remembering the category
// it was opened from.
export type ActivityJump = (
  transaction: { id: string; accountId: string; date: string },
  from: Category,
) => void;

const day = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

// An entry without a date, like a partner purchase whose ledger row is
// missing, shows an empty cell rather than failing.
const dayOf = (date: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) ? day.format(new Date(date)) : "";

// The Activity column's width: wide enough for the plan's longest figure,
// since an amount is never cut off or shrunk. Tabular digits are 1ch wide,
// and the separators narrower, so ch over-measures slightly.
export function activityColumn(figures: number[]) {
  const longest = Math.max(...figures.map((value) => money(value).length));
  return `max(104px, ${longest}ch)`;
}

// The month's transactions in a category, opened from its Activity amount.
function ActivityPopover({
  category,
  onJump,
  property = false,
}: {
  category: Category;
  onJump: ActivityJump;
  property?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const label = money(category.activity);
  return (
    <Popover
      label={`${category.name} activity`}
      trigger={
        <button
          type="button"
          className={property ? planCell.property : planCell.amount}
          aria-label={`${label} activity in ${category.name}. Show transactions`}
        >
          {label}
        </button>
      }
      open={open}
      onOpenChange={setOpen}
      align={property ? "end" : "center"}
      size="wide"
    >
      {/* Its own component, so rows are built only while it's open. */}
      <ActivityList
        category={category}
        onJump={(entry) => {
          setOpen(false);
          onJump(entry, category);
        }}
      />
    </Popover>
  );
}

function ActivityList({
  category,
  onJump,
}: {
  category: Category;
  onJump: (entry: ActivityEntry) => void;
}) {
  const fade = useScrollFade();
  const entries = category.activityEntries;
  // A card's payment category lists only its payments; the rest of its
  // activity is the card spending its categories funded.
  const funded =
    category.activity - entries.reduce((total, item) => total + item.amount, 0);
  // Up and Down move between transactions, like a menu.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [...event.currentTarget.querySelectorAll("button")];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = rows[event.key === "ArrowDown" ? at + 1 : at - 1];
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  return (
    <div className={styles.panel}>
      <div className={styles.header}>{category.name}</div>
      {entries.length === 0 && funded === 0 ? (
        <p className={styles.empty}>No activity this month.</p>
      ) : (
        <div {...fade} className={styles.scroll} onKeyDown={onKeyDown}>
          <div className={`${styles.columns} ${styles.head}`} aria-hidden>
            <span>Account</span>
            <span>Date</span>
            <span>Payee</span>
            <span data-numeric>Amount</span>
          </div>
          {entries.map((entry) => {
            const date = dayOf(entry.date);
            const amount = money(entry.amount);
            return (
              <button
                key={entry.id}
                type="button"
                className={`${styles.columns} ${styles.row}`}
                aria-label={`${entry.payee}, ${amount}${date ? `, ${date}` : ""}, ${entry.account}. Open in register`}
                onClick={() => onJump(entry)}
              >
                <span title={entry.account}>{entry.account}</span>
                <span>{date}</span>
                <span title={entry.payee}>{entry.payee}</span>
                <span data-numeric>{amount}</span>
              </button>
            );
          })}
          {funded !== 0 && (
            <div className={`${styles.columns} ${styles.static}`}>
              <span title={category.pays?.name}>{category.pays?.name}</span>
              <span />
              <span>Funded card spending</span>
              <span data-numeric>{money(funded)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// The plan row's Activity amount, over the row's own Activity cell the way
// the Assigned amount is, since a button can't hold another.
export function ActivityCell({
  category,
  onJump,
}: {
  category: Category;
  onJump: ActivityJump;
}) {
  return (
    <div className={`${shell.columns} ${planCell.overlay}`}>
      <div className={styles.cell} data-optional>
        <ActivityPopover category={category} onJump={onJump} />
      </div>
    </div>
  );
}

// The details panel's Activity, which opens the same list, for plans too
// narrow to show the Activity column.
export function ActivityProperty({
  category,
  onJump,
}: {
  category: Category;
  onJump: ActivityJump;
}) {
  return <ActivityPopover category={category} onJump={onJump} property />;
}
