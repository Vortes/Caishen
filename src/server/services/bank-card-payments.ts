import type { Budget } from "~/domain/engine";
import { isRejectedSettlementImport } from "~/domain/partner-settlements";
import { paysCard } from "~/lib/card-payment-recognition";
import {
  SETTLEMENT_MATCH_DAYS,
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

// A connection's imports that no budget transaction records yet, in the cash
// accounts and credit cards they're mapped to. Pending imports are included
// only when asked for: nothing is recorded from them, but they can show what
// they will become once they post.
export function unrecordedImports(
  read: Extract<ReadConnection, { status: "ready" }>,
  budget: Budget,
  { pending = false }: { pending?: boolean } = {},
): ImportCandidate[] {
  const { connection, state } = read;
  const mappings = read.importMappings ?? read.mappings;
  const openingIds: OpeningIdIndex = new Map();
  return state.records.flatMap((record): ImportCandidate[] => {
    const mapping = mappings[record.current.providerAccountId];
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
      isRejectedSettlementImport(budget, record.providerTransactionIds) ||
      bankImportEligibility(mapping, record, openingIds) !== "eligible" ||
      budget.transactions.some(
        (transaction) =>
          !transaction.removed &&
          transaction.providerId === record.current.providerTransactionId,
      )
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

const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/**
 * One person's checking outflows and card inflows that are one card payment:
 * the same amount, dated at most SETTLEMENT_MATCH_DAYS apart, recognized by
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
  const matches = (cash: ImportCandidate, card: ImportCandidate) =>
    cash.accountKind === "cash" &&
    cash.amount < 0 &&
    card.accountKind === "credit" &&
    card.amount === -cash.amount &&
    Math.abs(day(cash.date) - day(card.date)) <= SETTLEMENT_MATCH_DAYS &&
    (destinationsOf(cash).length
      ? destinationsOf(cash).includes(card.accountId)
      : destinationsOf(card).includes(cash.accountId) ||
        paysCard(cash.record.current.name, card.record.current.name)) &&
    (destinationsOf(card).length
      ? destinationsOf(card).includes(cash.accountId)
      : destinationsOf(cash).length > 0 || paymentText(card));
  return candidates.flatMap((cash): [ImportCandidate, ImportCandidate][] => {
    const cards = candidates.filter((card) => matches(cash, card));
    if (cards.length !== 1) return [];
    const card = cards[0]!;
    if (candidates.filter((other) => matches(other, card)).length !== 1)
      return [];
    if (enteredByHand(cash) || enteredByHand(card)) return [];
    return [[cash, card]];
  });
}
