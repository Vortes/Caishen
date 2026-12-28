import {
  groupByAmount,
  matchesManualImport,
  onlyMatch,
} from "~/domain/register-entry";
import { rememberedPaymentDestinations } from "./bank-payment-memory";
import type { ImportRowState } from "./bank-import-rows";
import type { Budget, Transaction } from "~/domain/engine";
import { rejectedSettlementProviderId } from "~/domain/partner-settlements";
import { paysCard } from "~/lib/card-payment-recognition";
import {
  withinSettlementWindow,
  type SettlementCandidate,
} from "~/lib/settlement-recognition";
import type { StoredImport } from "~/server/integrations/transactions";
import {
  bankImportEligibility,
  type OpeningIdIndex,
} from "./bank-account-setup";
import type { ReadConnection } from "./banks/inbox";

export type ImportCandidate = SettlementCandidate & {
  connectionId: string;
  record: StoredImport;
  accountId: string;
};

export function paymentHistory(budget: Budget, states: ImportRowState[]) {
  const destinations = rememberedPaymentDestinations(budget, states);
  const recorded = new Set(
    states.flatMap((state) =>
      Object.values(state.resolved).flatMap((resolution) =>
        resolution.transactionId ? [resolution.transactionId] : [],
      ),
    ),
  );
  return {
    recorded,
    destinationsOf: (candidate: ImportCandidate) =>
      destinations(
        candidate.accountId,
        candidate.record.current.name,
        candidate.amount,
      ),
    manualMatch: (transaction: Transaction, candidate: ImportCandidate) =>
      !recorded.has(transaction.id) &&
      matchesManualImport(transaction, candidate),
  };
}

function importProviderIds(budget: Budget) {
  const recorded = new Set<string>();
  const rejected = new Set<string>();
  for (const transaction of budget.transactions) {
    if (!transaction.removed && transaction.providerId !== undefined)
      recorded.add(transaction.providerId);
    const id = rejectedSettlementProviderId(transaction);
    if (id !== undefined) rejected.add(id);
  }
  return { recorded, rejected };
}

// A connection's imports that no budget transaction records yet, in the cash
// accounts and credit cards they're mapped to. Pending imports are included
// only when asked for: nothing is recorded from them, but they can show what
// they will become once they post.
export function unrecordedImports(
  read: Extract<ReadConnection, { status: "ready" }>,
  budget: Budget,
  { pending = false }: { pending?: boolean } = {},
): ImportCandidate[] {
  const { connection, state, importMappings } = read;
  const openingIds: OpeningIdIndex = new Map();
  let ids: ReturnType<typeof importProviderIds> | undefined;
  return state.records.flatMap((record): ImportCandidate[] => {
    const mapping = importMappings[record.current.providerAccountId];
    const account = budget.accounts.find(
      (item) => item.id === mapping?.accountId,
    );
    if (
      !mapping ||
      (account?.kind !== "cash" && account?.kind !== "credit") ||
      record.removed ||
      (record.current.pending && !pending) ||
      record.matchStatus !== "confirmed" ||
      state.resolved[record.id] ||
      bankImportEligibility(mapping, record, openingIds) !== "eligible"
    )
      return [];
    // Only a rejection follows the import across changes of bank identity.
    ids ??= importProviderIds(budget);
    const { recorded, rejected } = ids;
    if (
      recorded.has(record.current.providerTransactionId) ||
      record.providerTransactionIds.some((id) => rejected.has(id))
    )
      return [];
    return [
      {
        key: `${connection.id}\u0000${record.id}`,
        userId: connection.clerkUserId,
        connectionId: connection.id,
        record,
        accountId: account.id,
        accountKind: account.kind,
        date: record.current.date,
        amount: -record.current.amountCents,
        text: record.current.merchantName ?? record.current.name,
      },
    ];
  });
}

/**
 * One person's checking outflows and card inflows that are one card payment:
 * the same amount, within the settlement window, recognized by
 * where that payee's payments went before or else by both descriptions, and
 * neither able to pair with anything else. A side that may be a payment
 * entered by hand pairs with nothing, so the payment is matched instead of
 * counted again.
 */
export function cardPaymentPairs(
  candidates: ImportCandidate[],
  destinationsOf: (candidate: ImportCandidate) => string[],
  enteredByHand: (candidate: ImportCandidate) => boolean,
): [cash: ImportCandidate, card: ImportCandidate][] {
  const paymentText = (candidate: ImportCandidate) =>
    /\b(?:payment|autopay|pmt)\b/i.test(candidate.record.current.name);
  const matches = (cash: ImportCandidate, card: ImportCandidate) => {
    if (
      cash.accountKind !== "cash" ||
      cash.amount >= 0 ||
      card.accountKind !== "credit" ||
      card.amount !== -cash.amount ||
      !withinSettlementWindow(cash.date, card.date)
    )
      return false;
    const cashDestinations = destinationsOf(cash);
    const cardDestinations = destinationsOf(card);
    return (
      (cashDestinations.length
        ? cashDestinations.includes(card.accountId)
        : cardDestinations.includes(cash.accountId) ||
          paysCard(cash.record.current.name, card.record.current.name)) &&
      (cardDestinations.length
        ? cardDestinations.includes(cash.accountId)
        : cashDestinations.length > 0 || paymentText(card))
    );
  };
  const byAmount = groupByAmount(candidates);
  return candidates.flatMap((cash): [ImportCandidate, ImportCandidate][] => {
    if (cash.accountKind !== "cash" || cash.amount >= 0) return [];
    const card = onlyMatch(byAmount.get(-cash.amount), (item) =>
      matches(cash, item),
    );
    if (
      !card ||
      onlyMatch(byAmount.get(cash.amount), (other) => matches(other, card)) !==
        cash
    )
      return [];
    if (enteredByHand(cash) || enteredByHand(card)) return [];
    return [[cash, card]];
  });
}
