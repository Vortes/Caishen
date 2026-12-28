import { z } from "zod";
import type { Account, Budget, Transaction } from "./engine";
import { isPartnerLedger } from "./partner-ledger";
import { partnerKey, storedDay, storedIdentifier } from "./shared-ledger";

// Settlement contract
//
// - A settlement is one payment from one partner to the other: a Venmo,
//   Zelle, or bank transfer, or a payment into the other partner's credit
//   card. It has two legs, one in each partner's budget, and it never
//   exists with only one of them.
// - A `partnerSettlement` row is household data, so both partners' browsers
//   hold it. It carries only ledger facts: who paid, the payment date, the
//   amount, how it was sent (`method`), whether either partner confirmed
//   it, and the history of those facts. No account, bank, or category of
//   either budget is ever copied into it.
// - A leg is an ordinary transaction in that partner's own budget, private
//   to them: kind "reimbursement", `linkedCounterpartyAccountId` naming
//   their Partner account, and `partnerSettlementId` naming the
//   settlement. The payer's leg is an outflow from a cash account; the
//   recipient's is an inflow into a cash account or a credit card. A leg is
//   reviewed when it is recorded: its settlement's `confirmed` says whether
//   it still needs review, so one confirmation, by either partner, resolves
//   both sides.
// - Accounting is each leg's own (src/domain/engine.ts replay): a leg moves
//   its owner's Partner account by -amount and their paired envelope by
//   +amount, never Ready to Assign. A leg into a credit card counts as a
//   repayment received and paid straight into that card. Since both legs
//   are always recorded and removed together, with equal and opposite
//   amounts, both Partner accounts move by the same amount the other way.
// - Legs come from bank imports. When one partner's import of money sent to
//   the other and the other's import of money received match by amount,
//   date, and direction (src/server/services/partner-settlements.ts), the
//   server records the settlement and both legs in one operation, which a
//   partner's browser can't do, and links each import to its leg. The legs
//   can't be edited, removed, or merged through the register.
// - A `partnerRequest` row is household data too: one partner asking the
//   other to pay, with the amount and the day it was asked. The newest
//   request is the open one; older ones stay as they were. What's paid
//   toward it is every settlement from the other partner dated on or after
//   it, and it closes when that reaches the amount. No deadline, no
//   reminders.

export const SETTLEMENT_HISTORY_REASONS = [
  "matched",
  "confirmed",
  "removed",
] as const;

const positiveCents = z
  .number()
  .int()
  .safe()
  .refine((value) => value > 0, "Amount must be positive");

export const partnerSettlementChangeSchema = z.object({
  actorId: storedIdentifier,
  at: z.string().optional(),
  operationId: storedIdentifier,
  reason: z.enum(SETTLEMENT_HISTORY_REASONS),
});

export type PartnerSettlementChange = z.infer<
  typeof partnerSettlementChangeSchema
>;

export const partnerSettlementSchema = z.object({
  id: storedIdentifier,
  payerId: storedIdentifier,
  // The payer's leg date and the amount they sent.
  date: storedDay,
  amount: positiveCents,
  // The bank's name for how it was sent, such as Venmo or card payment.
  method: z.string().min(1).max(120),
  confirmed: z.boolean(),
  removed: z.boolean().optional(),
  history: z.array(partnerSettlementChangeSchema),
});

export type PartnerSettlement = z.infer<typeof partnerSettlementSchema>;

export const partnerRequestSchema = z.object({
  id: storedIdentifier,
  requesterId: storedIdentifier,
  date: storedDay,
  // The amount the requester asked for.
  amount: positiveCents,
});
export type PartnerRequest = z.infer<typeof partnerRequestSchema>;

/** A leg's transaction id: one per partner per settlement. */
export function settlementLegId(settlementId: string, userId: string): string {
  return partnerKey([settlementId, userId, "leg"]);
}

/** Whether a transaction is one partner's leg of a settlement. */
export function isSettlementLeg(
  transaction: Pick<Transaction, "partnerSettlementId">,
): boolean {
  return transaction.partnerSettlementId !== undefined;
}

export function rejectedSettlementProviderId(transaction: Transaction) {
  return transaction.removed && isSettlementLeg(transaction)
    ? transaction.providerId
    : undefined;
}

/** A rejected leg stays in review even when the bank updates its identity. */
export function isRejectedSettlementImport(
  budget: Pick<Budget, "transactions">,
  providerIds: readonly string[],
): boolean {
  return budget.transactions.some((transaction) => {
    const id = rejectedSettlementProviderId(transaction);
    return id !== undefined && providerIds.includes(id);
  });
}

export function acceptsSettlementLeg(
  account: Account | undefined,
  amount: number,
) {
  return account?.kind === "cash" || (account?.kind === "credit" && amount > 0);
}

/**
 * Why a stored budget's settlement legs don't read: a leg must be a repayment
 * linked to the budget's Partner account, or the closed account of the
 * former partner it settled with, out of a cash account, or into a cash
 * account or credit card. Legacy partner kinds must read here so the
 * household can convert them before running current accounting.
 */
export function storedSettlementLegIssues(
  budget: Pick<Budget, "accounts" | "transactions">,
): string[] {
  return budget.transactions.some((transaction) => {
    if (transaction.removed || !isSettlementLeg(transaction)) return false;
    const account = budget.accounts.find(
      (item) => item.id === transaction.accountId,
    );
    const linked = budget.accounts.find(
      (item) => item.id === transaction.linkedCounterpartyAccountId,
    );
    return (
      !linked ||
      !(
        isPartnerLedger(linked) ||
        linked.kind === "partner" ||
        linked.kind === "former-partner"
      ) ||
      transaction.kind !== "reimbursement" ||
      !transaction.amount ||
      transaction.categoryId !== undefined ||
      transaction.lines !== undefined ||
      transaction.counterpartyShare !== undefined ||
      !acceptsSettlementLeg(account, transaction.amount)
    );
  })
    ? ["Invalid partner settlement leg"]
    : [];
}

/** The settlements that count: not removed. */
export function activeSettlements(
  settlements: PartnerSettlement[] | undefined,
): PartnerSettlement[] {
  return (settlements ?? []).filter((settlement) => !settlement.removed);
}

export type OpenRequest = PartnerRequest & {
  // Settlements from the other partner since it was asked.
  paid: number;
  left: number;
};

/**
 * The household's newest request, with what's been paid toward it: every
 * settlement from the partner it asked, dated on or after it. Null when
 * nobody has asked.
 */
export function openRequest(
  requests: PartnerRequest[] | undefined,
  settlements: PartnerSettlement[] | undefined,
): OpenRequest | null {
  // Requests are kept in the order they were made.
  const latest = requests?.at(-1);
  if (!latest) return null;
  const paid = activeSettlements(settlements)
    .filter(
      (settlement) =>
        settlement.payerId !== latest.requesterId &&
        settlement.date >= latest.date,
    )
    .reduce((total, settlement) => total + settlement.amount, 0);
  return { ...latest, paid, left: Math.max(0, latest.amount - paid) };
}
