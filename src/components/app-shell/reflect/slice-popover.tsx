"use client";

import type { SpendingEntry } from "~/domain/spending";
import { useScrollFade } from "../use-scroll-fade";
import { money } from "../model";
import { useEntryDetails } from "./use-entry-details";
import { Button } from "~/components/ui/button";
import shell from "../shell.module.css";
import { seriesColor } from "./chart-utils";
import type { ChartItem } from "./report";
import styles from "./reflect.module.css";

// YNAB's slice popover's content: the slice's transactions where you
// clicked. Your own open in their account's register; a partner's shared
// purchases aren't in your register, so they're listed but not openable.
export function SlicePanel({
  item,
  entries,
  onOpenEntry,
  onDrill,
  onClose,
}: {
  item: ChartItem;
  entries: SpendingEntry[];
  onOpenEntry: (entry: SpendingEntry) => void;
  onDrill?: () => void;
  onClose: () => void;
}) {
  const details = useEntryDetails();
  const fade = useScrollFade();
  return (
    <div className={styles.slicePanel}>
      <div className={styles.sliceHeader}>
        <span
          className={styles.sliceSwatch}
          style={{ background: seriesColor(item.slot) }}
          aria-hidden
        />
        <strong className={shell.truncate}>{item.name}</strong>
        <span>
          {entries.length}{" "}
          {entries.length === 1 ? "transaction" : "transactions"} ·{" "}
          {money(item.total)}
        </span>
      </div>
      <div className={styles.sliceTable} role="group" aria-label="Transactions">
        <div {...fade} className={styles.sliceRows}>
          <div className={styles.sliceColumns} data-header aria-hidden>
            <span>Account</span>
            <span>Date</span>
            <span>Payee</span>
            <span>Amount</span>
          </div>
          {entries.map((entry) => {
            const { account, date, inflow, amount } = details(entry);
            const cells = (
              <>
                <span className={shell.truncate}>{account}</span>
                <span>{date}</span>
                <span className={shell.truncate} title={entry.payee}>
                  {entry.payee}
                </span>
                <span data-inflow={inflow}>{amount}</span>
              </>
            );
            return entry.paidByYou ? (
              <button
                type="button"
                key={entry.id}
                className={styles.sliceColumns}
                title="Open in its account"
                onClick={() => onOpenEntry(entry)}
              >
                {cells}
              </button>
            ) : (
              <div key={entry.id} className={styles.sliceColumns} data-static>
                {cells}
              </div>
            );
          })}
        </div>
      </div>
      <div className={styles.popoverFooter}>
        {onDrill && (
          <Button variant="quiet" size="sm" onClick={onDrill}>
            Show categories
          </Button>
        )}
        <Button size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}
