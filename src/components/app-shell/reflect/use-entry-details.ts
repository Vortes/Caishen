"use client";

import type { SpendingEntry } from "~/domain/spending";
import { money, shortDay } from "../model";
import { useShellData } from "../shell-data";

export function useEntryDetails() {
  const { accounts, partner } = useShellData();
  return (entry: SpendingEntry) => ({
    account: entry.paidByYou
      ? (accounts.find((account) => account.id === entry.accountId)?.name ??
        "Account")
      : `Paid by ${partner?.name ?? "your partner"}`,
    date: shortDay(entry.date),
    inflow: entry.amount < 0 || undefined,
    amount: money(-entry.amount, true),
  });
}
