"use client";

import { SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { IconButton } from "~/components/ui/icon-button";
import { isCounterparty } from "~/domain/engine";
import { money, type Account } from "./model";
import {
  ReconcilePopover,
  reconciledLabel,
  type Reconciling,
} from "./reconcile";
import { PersonSummary } from "./person-register";
import { useShellData } from "./shell-data";
import styles from "./shell.module.css";

// YNAB's balance equation: what the bank has cleared, plus what hasn't
// cleared yet, is the balance the budget works with. One account's summary also
// reconciles it.
export function AccountSummary({
  accounts,
  account,
  ledgerMonth,
  reconciling,
}: {
  accounts: Account[];
  account?: Account;
  ledgerMonth?: string;
  reconciling: Reconciling;
}) {
  const { today } = useShellData();
  const working = accounts.reduce((sum, item) => sum + item.balance, 0);
  const uncleared = accounts.reduce((sum, item) => sum + item.uncleared, 0);
  // No bank clears a person's entries: their balance is just what one of
  // you owes the other.
  if (account && isCounterparty(account))
    return <PersonSummary account={account} month={ledgerMonth} />;
  return (
    <div className={styles.accountSummary}>
      <BalanceList
        cleared={money(working - uncleared)}
        uncleared={money(uncleared)}
        working={money(working)}
      />
      {/* Reconciling compares one account with one bank statement. */}
      {account && (
        <div className={styles.summaryActions}>
          <span className={styles.reconciledLabel}>
            {reconciledLabel(account, today)}
          </span>
          <ReconcilePopover account={account} reconciling={reconciling}>
            <Button size="sm">Reconcile</Button>
          </ReconcilePopover>
        </div>
      )}
    </div>
  );
}

export function BalanceList({
  cleared,
  uncleared,
  working,
}: {
  cleared: ReactNode;
  uncleared: ReactNode;
  working: ReactNode;
}) {
  return (
    <dl className={styles.balances}>
      <div>
        <dt>Cleared</dt>
        <dd>{cleared}</dd>
      </div>
      <span className={styles.balanceOperator} aria-hidden>
        +
      </span>
      <div>
        <dt>Uncleared</dt>
        <dd>{uncleared}</dd>
      </div>
      <span className={styles.balanceOperator} aria-hidden>
        =
      </span>
      <div data-total>
        <dt>Working balance</dt>
        <dd>{working}</dd>
      </div>
    </dl>
  );
}

export function isTyping(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

// "/" focuses the field, like Linear; Escape clears it and leaves.
export function SearchField({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.metaKey ||
        event.ctrlKey ||
        isTyping(event.target)
      )
        return;
      event.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  return (
    <label className={styles.toolbarSearch}>
      <SearchIcon size={13} className={styles.searchIcon} aria-hidden />
      <input
        ref={input}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        aria-keyshortcuts="/"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onChange("");
          event.currentTarget.blur();
        }}
      />
      {value ? (
        <IconButton size="sm" label="Clear search" onClick={() => onChange("")}>
          <XIcon aria-hidden />
        </IconButton>
      ) : (
        <kbd className={styles.searchKey} aria-hidden>
          /
        </kbd>
      )}
    </label>
  );
}
