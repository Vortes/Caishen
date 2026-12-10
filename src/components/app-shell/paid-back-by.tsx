"use client";

import { HandCoinsIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { newId } from "~/components/budget/format";
import { Button } from "~/components/ui/button";
import barStyles from "~/components/ui/action-bar.module.css";
import { Menu, MenuItem, MenuSeparator } from "~/components/ui/menu";
import { counterpartyRegisterEntries } from "~/domain/engine";
import { money, shortDay } from "./model";
import { isLinked, usePeople } from "./people";
import { useShellData } from "./shell-data";
import { useTransactionEntry } from "./transaction-entry";

// Says which person paid one selected inflow: a card payment the bank
// called a statement credit, a deposit, or a repayment matched to the wrong
// person. The partner isn't offered; they pay through a settlement.
export function PaidBackByAction({
  transactionId,
  disabled,
}: {
  transactionId: string | null;
  disabled: boolean;
}) {
  const { view, saveCommand, holdOpen } = useTransactionEntry();
  const { accounts } = useShellData();
  const { people } = usePeople();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const transaction = view.budget.transactions.find(
    (item) => item.id === transactionId,
  );
  // The selection can change under an open menu, as when a refused
  // approval checks its rows again; the menu closes with it.
  if (open && !transaction) setOpen(false);
  const showing = open && Boolean(transaction);
  useEffect(() => (showing ? holdOpen() : undefined), [showing, holdOpen]);
  const payers = people.filter((person) => !isLinked(person) && !person.closed);
  const from = transaction?.linkedCounterpartyAccountId;
  if (!transaction || (!payers.length && !from)) return null;
  const { amount, date } = transaction;
  // What they owed when it arrived, before this payment counted: the
  // engine's test for the same choice.
  const owedThen = (accountId: string) =>
    counterpartyRegisterEntries(view.budget, { accountId, cutoff: date })
      .map((entry) => entry.amount)
      .reduce((total, entry) => total + entry, 0) +
    (accountId === from ? amount : 0);
  const card =
    accounts.find((item) => item.id === transaction.accountId)?.kind ===
    "credit";
  const say = (
    counterpartyAccountId: string | null,
    summary: string,
    event: { preventDefault: () => void },
  ) => {
    const failure = saveCommand(
      {
        type: "transaction.repayment",
        id: newId(),
        transactionId: transaction.id,
        counterpartyAccountId,
      },
      summary,
    );
    if (!failure) return;
    event.preventDefault();
    setError(failure);
  };
  return (
    <Menu
      label="Who paid it"
      trigger={
        <Button size="sm" disabled={disabled}>
          <HandCoinsIcon aria-hidden />
          Paid back by
        </Button>
      }
      anchor={<span className={barStyles.anchor} aria-hidden />}
      side="top"
      align="end"
      open={open}
      onOpenChange={(next) => {
        if (next) setError("");
        setOpen(next);
      }}
      error={error}
    >
      {payers.map((person) => {
        const owed = owedThen(person.id);
        return (
          <MenuItem
            key={person.id}
            title={person.name}
            detail={
              person.id === from
                ? "Paid this"
                : owed <= 0
                  ? `Owed you nothing on ${shortDay(date)}`
                  : owed < amount
                    ? `Owed you only ${money(owed)} on ${shortDay(date)}`
                    : `Owed you ${money(owed)} on ${shortDay(date)}`
            }
            disabled={disabled || person.id === from || owed < amount}
            onSelect={(event) =>
              say(
                person.id,
                `Recorded ${money(amount)} from ${person.name}`,
                event,
              )
            }
          />
        );
      })}
      {from && (
        <>
          <MenuSeparator />
          <MenuItem
            title="Not a repayment"
            detail={
              card ? "Make it a statement credit" : "Send it to Ready to Assign"
            }
            disabled={disabled}
            onSelect={(event) =>
              say(
                null,
                card
                  ? `${money(amount)} is a statement credit again`
                  : `${money(amount)} is in Ready to Assign again`,
                event,
              )
            }
          />
        </>
      )}
    </Menu>
  );
}
