"use client";

import grid from "~/components/ui/register.module.css";

import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import type { View } from "~/components/budget/types";
import { lineField } from "~/components/transactions/transaction-draft";
import { halfOf } from "~/domain/counterparty";
import type { CounterpartyShare, TransactionLine } from "~/domain/engine";
import { money, type Transaction } from "./model";
import {
  ShareLabel,
  ShareMenu,
  keepShare,
  useShareParties,
} from "./share-field";
import { useTransactionEntry } from "./transaction-entry";
import styles from "./share.module.css";

type BudgetTransaction = View["budget"]["transactions"][number];
type Who = (share: CounterpartyShare) => string;

// The lines a share can sit on: a split's lines, or the transaction itself
// as one line, even before it has a category.
function shareLines(transaction: BudgetTransaction): TransactionLine[] {
  return (
    transaction.lines ?? [
      {
        id: transaction.id,
        categoryId: transaction.categoryId ?? "",
        amount: transaction.amount,
        counterpartyShare: transaction.counterpartyShare,
      },
    ]
  );
}

// The shares on a transaction's lines, added up by who owes them.
function shareTotal(who: Who, transaction: BudgetTransaction) {
  const shares = shareLines(transaction)
    .map((line) => line.counterpartyShare)
    .filter((share): share is CounterpartyShare => Boolean(share?.amount));
  if (!shares.length) return null;
  return {
    share: {
      ...shares[0]!,
      amount: shares.reduce((sum, share) => sum + share.amount, 0),
    },
    name: [...new Set(shares.map((share) => who(share)))].join(", "),
  };
}

function shareNotice(
  who: Who,
  payee: string,
  before: CounterpartyShare | null | undefined,
  share: CounterpartyShare | null,
) {
  if (share?.amount)
    return `${who(share)}’s share of ${payee} is ${money(share.amount)}.`;
  return before?.amount && share
    ? `Wrote off the share of ${payee}.`
    : `${payee} is all yours now.`;
}

// The register's Share cell, over its row in the Share column. On one line
// with no share, the cell itself is the usual split: one click shares half
// with the partner, or whoever was shared with last, and the caret at the
// column's edge opens the share menu for every other way. A line with a
// share opens the menu from the share. A split opens the editor, where each
// line has its own.
export function ShareCell({
  row,
  accountColumn,
}: {
  row: Transaction;
  accountColumn: boolean;
}) {
  const entry = useTransactionEntry();
  const { view, who, people, partner } = useShareParties();
  const cell = useRef<HTMLButtonElement>(null);
  // The split button is gone once it has split; focus follows to the share
  // that took its place.
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    cell.current?.focus();
  });
  if (!row.actions.share) return null;
  const transactionId = row.id;
  const transaction =
    row.source === "budget"
      ? view.budget.transactions.find((item) => item.id === transactionId)
      : undefined;
  if (row.source === "budget" && !transaction) return null;
  const lines = transaction
    ? shareLines(transaction)
    : [{ id: row.id, categoryId: row.categoryId ?? "", amount: row.amount }];
  const total = transaction ? shareTotal(who, transaction) : null;
  const label = total && <ShareLabel share={total.share} name={total.name} />;
  const payee = row.payee;
  const slot = (content: ReactNode) => (
    <div
      className={`${grid.columns} ${styles.shareActions}`}
      data-accounts={accountColumn || undefined}
    >
      <span className={styles.shareSlot}>{content}</span>
    </div>
  );
  const button = (
    <button
      // Its own button, apart from the caret, so a cell that has just lost
      // its share starts out hidden instead of fading away from there.
      key="share"
      ref={cell}
      type="button"
      className={styles.shareButton}
      data-empty={!label || undefined}
      aria-label={
        total
          ? `${total.name}’s share of ${payee}: ${money(total.share.amount)}. Change`
          : `Share ${payee}`
      }
      onClick={
        lines.length > 1
          ? () =>
              entry.start({
                transactionId,
                field: lineField(lines[0]!.id, "counterpartyShare"),
              })
          : undefined
      }
    >
      {label ?? (
        <>
          <PlusIcon size={12} aria-hidden />
          Share
        </>
      )}
    </button>
  );
  if (lines.length > 1) return slot(button);
  const line = lines[0]!;
  const saved = line.counterpartyShare;
  const change = (share: CounterpartyShare | null) => {
    // Imports resolve through the editor, with the share already set.
    if (row.source === "bank")
      return entry.start({
        transactionId,
        field: line.categoryId ? "counterpartyShare" : "categoryId",
        counterpartyShare: share,
      })
        ? null
        : "Save or cancel the open transaction first.";
    return entry.saveShare(
      transactionId,
      line.id,
      share,
      shareNotice(who, payee, saved, share),
    );
  };
  const half = halfOf(line.amount);
  const usual = partner ?? people[0];
  const split = !label && usual && half > 0 ? usual : null;
  return slot(
    <>
      {split && (
        <button
          type="button"
          className={styles.shareButton}
          data-empty
          data-split
          aria-label={`Share half of ${payee} with ${split.name}: ${money(half)}`}
          onClick={() => {
            const failure = change(
              keepShare(
                saved,
                { accountId: split.id, amount: half },
                partner?.id,
              ),
            );
            if (failure) entry.alert(failure);
            else refocus.current = true;
          }}
        >
          <span className={styles.shareWho}>{split.name}</span>
          <span className={styles.splitAmount}>{money(half)}</span>
        </button>
      )}
      <ShareMenu
        amount={Math.abs(line.amount)}
        share={saved}
        saved={saved}
        skipped={split?.id}
        align={split ? "end" : "start"}
        onChange={change}
      >
        {split ? (
          <button
            key="caret"
            type="button"
            className={`${styles.shareButton} ${styles.shareCaret}`}
            data-empty
            aria-label={`Share ${payee} another way`}
          >
            <ChevronDownIcon size={14} aria-hidden />
          </button>
        ) : (
          button
        )}
      </ShareMenu>
    </>,
  );
}
