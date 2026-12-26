import { z } from "zod";
import { classifyRegisterEntry } from "./register-entry";
import type { Changes } from "./changes";
import type { Budget, Transaction, TransactionLine } from "./engine";
import {
  counterpartyLines,
  countsInRegister,
  shareContribution,
  spendingCategory,
} from "./counterparty";
import type { PartnerSettlement } from "./partner-settlements";
import { payeeKey } from "./payee-memory";
import { personRole } from "./person-role";
import {
  isPersonalLedger,
  partnerKey,
  storedDay,
  storedIdentifier,
  type AccountingState,
} from "./shared-ledger";

// Each partner sees the shared ledger with opposite balances. A positive
// balance means the other partner owes the viewer money.
//
// Mirrored-entry contract
//
// - A `partnerEntry` row is household data, so both partners' browsers hold
//   it. It carries only ledger facts: who paid, the date, payee, memo,
//   status, the shared line's amount, the other partner's share, and the
//   history of those facts. Nothing else of either budget is ever copied
//   into it: no category, no other line, no other account, no
//   Reimbursements data.
// - A `partnerEntrySide` row is one partner's private side of an entry, in
//   their own budget: the category their part of it belongs to. Only its
//   owner's browser holds it.
// - A mirrored entry's source is the payer's transaction line whose share
//   names their Partner account. Its id is partnerEntryId(payer, transaction,
//   line), and `source` names that line. The engine keeps the entry equal to
//   its source after every command (synchronizePartnerEntries); edits made
//   from either side (the `partner.edit` command) change the source line,
//   from which the entry follows. An entry whose source loses its partner
//   share, or is removed, is marked removed and keeps its history.
// - The payer's accounting is the line's own (src/domain/counterparty.ts).
//   The other partner's accounting is the entry's, and works like a credit
//   card purchase with their Partner account as the card (ADR 0015): the
//   account moves by mirroredChange, and their side's category, once
//   chosen, carries their share as credit spending. What the category holds
//   funds it into the paired envelope; the rest is credit overspending in
//   the category and unfunded credit on the account. An uncategorized share
//   is unfunded and holds nothing from Ready to Assign. The envelope's
//   available amount is its float minus the account's balance and its
//   unfunded credit. Paying them more than it holds is cash overspending
//   that resets at month end, as a card payment category's does. A former
//   partner's frozen entries keep these rules.

export const PARTNER_HISTORY_FIELDS = [
  "share",
  "amount",
  "date",
  "payee",
  "status",
  "memo",
] as const;

const cents = z.number().int().safe();

export const partnerEntryChangeSchema = z.object({
  actorId: storedIdentifier,
  at: z.string().optional(),
  operationId: storedIdentifier,
  // Purchases recorded before the payer's import can still have "recorded"
  // and "matched" in their history.
  reason: z.enum([
    "created",
    "recorded",
    "matched",
    "updated",
    "removed",
    "restored",
  ]),
  changes: z
    .array(
      z.object({
        field: z.enum(PARTNER_HISTORY_FIELDS),
        previous: z.union([z.string(), cents]),
        next: z.union([z.string(), cents]),
      }),
    )
    .optional(),
});

export type PartnerEntryChange = z.infer<typeof partnerEntryChangeSchema>;

export const partnerEntryObject = z.object({
  id: storedIdentifier,
  payerId: storedIdentifier,
  source: z
    .object({
      transactionId: storedIdentifier,
      lineId: storedIdentifier,
      hasPurposeCategory: z.boolean(),
      onSplitPurchase: z.boolean(),
    })
    .optional(),
  date: storedDay,
  payee: z.string(),
  // Either partner can edit the payer's transaction memo.
  memo: z.string().optional(),
  status: z.enum(["pending", "posted"]),
  // The shared line as the payer recorded it, negative for a purchase.
  amount: cents.refine((value) => value !== 0),
  // The other partner's part of the amount.
  share: cents.nonnegative(),
  removed: z.boolean().optional(),
  history: z.array(partnerEntryChangeSchema),
});
export const shareWithinAmount = [
  (entry: { share: number; amount: number }) =>
    entry.share <= Math.abs(entry.amount),
  { message: "A partner's share can't exceed the shared amount" },
] as const;
export const partnerEntrySchema = partnerEntryObject.refine(
  ...shareWithinAmount,
);

export type PartnerEntry = z.infer<typeof partnerEntrySchema>;

// A former partner's entry, kept in each budget under the closed account it
// belonged to when the partnership ended. It never changes again.
export const formerPartnerEntrySchema = partnerEntryObject
  .extend({ accountId: storedIdentifier })
  .refine(...shareWithinAmount);

export type FormerPartnerEntry = z.infer<typeof formerPartnerEntrySchema>;

// A partner's side names one category or splits their part across several.
export const partnerSideLineSchema = z.object({
  id: storedIdentifier,
  categoryId: storedIdentifier,
  amount: cents,
});
export const partnerSideSchema = z.object({
  categoryId: storedIdentifier.optional(),
  lines: z.array(partnerSideLineSchema).optional(),
});

export type PartnerSideLine = z.infer<typeof partnerSideLineSchema>;
export type PartnerSide = z.infer<typeof partnerSideSchema>;

/** A mirrored entry's id: the payer's transaction line it mirrors. */
export function partnerEntryId(
  payerId: string,
  transactionId: string,
  lineId: string,
): string {
  return partnerKey([payerId, transactionId, lineId]);
}

/** The budget's Partner account, when the household is partnered. */
export function partnerAccountOf(
  budget: Pick<Budget, "accounts">,
): Budget["accounts"][number] | undefined {
  return budget.accounts.find((account) => personRole(account) === "partner");
}

function partnerLines(
  transaction: Transaction,
  accountId: string,
): TransactionLine[] {
  return counterpartyLines(transaction).filter(
    (line) => line.counterpartyShare?.accountId === accountId,
  );
}

/** Whether an account holds a partner ledger: the partner's, or a former one's. */
export const isPartnerLedger = (
  account: Pick<Budget["accounts"][number], "kind" | "linkedUserId" | "closed">,
) => {
  const role = personRole(account);
  return role === "partner" || role === "former-partner";
};

/**
 * The ledger entries behind one partner ledger account: the household's
 * shared entries for the Partner account, or the frozen entries a former
 * partner's closed account keeps.
 */
export function ledgerEntries(
  budget: Pick<Budget, "accounts" | "formerPartnerEntries">,
  shared: PartnerEntry[] | undefined,
  accountId: string,
): PartnerEntry[] {
  const account = budget.accounts.find((item) => item.id === accountId);
  const role = account && personRole(account);
  if (role === "partner") return shared ?? [];
  if (role !== "former-partner") return [];
  return (budget.formerPartnerEntries ?? []).filter(
    (entry) => entry.accountId === accountId,
  );
}

/** Whether an active mirrored entry counts toward balances by the cutoff day. */
export function entryCounts(entry: PartnerEntry, cutoff: string): boolean {
  return (
    entry.date <= cutoff && !(entry.status === "pending" && entry.amount > 0)
  );
}

/**
 * How an entry moves the viewer's Partner account: positive when the
 * partner owes the viewer more.
 */
export function mirroredChange(entry: PartnerEntry, viewerId: string): number {
  const payerChange = shareContribution(entry.amount, {
    amount: entry.share,
  });
  return entry.payerId === viewerId ? payerChange : -payerChange || 0;
}

/**
 * The entries one partner's accounting takes from the shared ledger: the
 * other's purchases. Their own come from their transactions.
 */
export function mirroredEntries(
  entries: PartnerEntry[] | undefined,
  viewerId: string,
): PartnerEntry[] {
  return (entries ?? []).filter(
    (entry) => !entry.removed && entry.payerId !== viewerId,
  );
}

/** A matched entry keeps its original id even when its source has a different one. */
function entriesBySource(
  entries: PartnerEntry[] | undefined,
): Map<string, PartnerEntry> {
  const bySource = new Map<string, PartnerEntry>();
  for (const entry of entries ?? []) {
    if (!entry.source) continue;
    const { transactionId, lineId } = entry.source;
    bySource.set(partnerEntryId(entry.payerId, transactionId, lineId), entry);
  }
  return bySource;
}

/**
 * The category the viewer's side of an entry belongs to, when it names one
 * of their spending categories.
 */
export function sideCategory(
  budget: Pick<Budget, "categories" | "partnerSides">,
  entryId: string,
): string | undefined {
  const categoryId = budget.partnerSides?.[entryId]?.categoryId;
  const category = budget.categories.find((item) => item.id === categoryId);
  return category && spendingCategory(category) ? category.id : undefined;
}

/**
 * How the viewer's side of an entry spends its change: the whole change in
 * its category, or each split line in its own. What the lines leave of the
 * change, once the share is edited after the split, spends nowhere until
 * it's categorized.
 */
export function sideSpending(
  budget: Pick<Budget, "categories" | "partnerSides">,
  entryId: string,
  change: number,
): [categoryId: string, amount: number][] {
  const lines = budget.partnerSides?.[entryId]?.lines;
  if (!lines) {
    const categoryId = sideCategory(budget, entryId);
    return categoryId ? [[categoryId, change]] : [];
  }
  return lines.flatMap((line) => {
    const category = budget.categories.find(
      (item) => item.id === line.categoryId,
    );
    return category && spendingCategory(category)
      ? [[category.id, line.amount] as [string, number]]
      : [];
  });
}

/**
 * Whether the viewer's side of an entry still needs a category: it has
 * none, or it's a split whose lines no longer add up to the change after a
 * share edit.
 */
export function sideNeedsCategory(
  budget: Pick<Budget, "categories" | "partnerSides">,
  entry: Pick<PartnerEntry, "id" | "share">,
  change: number,
): boolean {
  return budget.partnerSides?.[entry.id]?.lines
    ? sideSpending(budget, entry.id, change).reduce(
        (total, [, amount]) => total + amount,
        0,
      ) !== change
    : !sideCategory(budget, entry.id) && entry.share > 0;
}

/** Why a budget's partner sides don't read, as reference issues. */
export function partnerSideIssues(
  budget: Pick<Budget, "categories" | "partnerSides">,
): string[] {
  return Object.values(budget.partnerSides ?? {}).some((side) =>
    [
      side.categoryId,
      ...(side.lines ?? []).map((line) => line.categoryId),
    ].some((categoryId) => {
      if (categoryId === undefined) return false;
      const category = budget.categories.find((item) => item.id === categoryId);
      return !category || !spendingCategory(category);
    }),
  )
    ? ["Invalid partner entry category reference"]
    : [];
}

export type PartnerLedgerRow = {
  id: string;
  kind: "purchase" | "refund" | "repayment" | "settlement";
  date: string;
  payee: string;
  memo?: string;
  status: "pending" | "posted";
  payerId: string;
  // The whole shared amount, and each partner's part of it.
  shared: number;
  you: number;
  partner: number;
  // Signed for the viewer: positive means the partner owes the viewer more.
  change: number;
  balance: number;
  categoryId?: string;
  // The viewer's split of their side of a partner's purchase.
  lines?: PartnerSideLine[];
  // The viewer's payee memory for an entry they haven't categorized.
  suggestedCategoryId?: string;
  needsCategory: boolean;
  // The viewer's own transaction and line, when they paid.
  transactionId?: string;
  lineId?: string;
  entryId?: string;
  // A settlement: the household's record of it, and how it was sent.
  settlementId?: string;
  method?: string;
  confirmed?: boolean;
  shareMode: { mode: "edit" } | { mode: "read"; reason: string };
  history: PartnerEntryChange[];
};

/**
 * The viewer's Partner register, newest first, with a running balance that
 * ends at the Partner account's balance: their own shared lines and
 * settlement legs from their budget, and their partner's entries from the
 * shared ledger.
 */
export function partnerLedgerRows(
  budget: Budget,
  entries: PartnerEntry[] | undefined,
  cutoff: string,
  settlements?: PartnerSettlement[],
  partner = partnerAccountOf(budget),
): PartnerLedgerRow[] {
  const viewerId = budget.userId;
  if (!partner) return [];
  const bySource = entriesBySource(entries);
  const rows: Omit<PartnerLedgerRow, "balance">[] = [];
  for (const transaction of budget.transactions) {
    if (!countsInRegister(transaction, cutoff)) continue;
    if (transaction.linkedCounterpartyAccountId === partner.id) {
      const settlement = settlements?.find(
        (item) => item.id === transaction.partnerSettlementId,
      );
      rows.push({
        id: settlement?.id ?? `${transaction.id}:repayment`,
        kind: settlement ? "settlement" : "repayment",
        date: transaction.date,
        payee: transaction.payee,
        memo: transaction.memo,
        status: transaction.status,
        payerId: settlement?.payerId ?? "",
        shared: settlement?.amount ?? 0,
        you: 0,
        partner: 0,
        change: -transaction.amount,
        categoryId: undefined,
        needsCategory: false,
        transactionId: transaction.id,
        settlementId: settlement?.id,
        method: settlement?.method,
        confirmed: settlement?.confirmed,
        shareMode: {
          mode: "read",
          reason: "Shares apply to purchases and refunds",
        },
        history: [],
      });
      continue;
    }
    const lines = partnerLines(transaction, partner.id);
    if (!lines.length) continue;
    const shareMode = classifyRegisterEntry(budget, transaction).capabilities
      .share;
    for (const line of lines) {
      const share = line.counterpartyShare!.amount;
      const sourceId = partnerEntryId(viewerId, transaction.id, line.id);
      const entry = bySource.get(sourceId);
      const shared = Math.abs(line.amount);
      rows.push({
        id: entry?.id ?? sourceId,
        kind: line.amount > 0 ? "refund" : "purchase",
        date: transaction.date,
        payee: transaction.payee,
        memo: transaction.memo,
        status: transaction.status,
        payerId: viewerId,
        shared,
        you: shared - share,
        partner: share,
        change: shareContribution(line.amount, line.counterpartyShare),
        categoryId: line.categoryId,
        needsCategory: false,
        transactionId: transaction.id,
        lineId: line.id,
        entryId: entry?.id,
        shareMode:
          shareMode.mode === "none"
            ? { mode: "read", reason: "Shares apply to purchases and refunds" }
            : shareMode,
        history: entry?.history ?? [],
      });
    }
  }
  for (const entry of mirroredEntries(entries, viewerId)) {
    if (!entryCounts(entry, cutoff)) continue;
    const categoryId = sideCategory(budget, entry.id);
    const lines = budget.partnerSides?.[entry.id]?.lines;
    const change = mirroredChange(entry, viewerId);
    const shared = Math.abs(entry.amount);
    const needsCategory = sideNeedsCategory(budget, entry, change);
    rows.push({
      id: entry.id,
      kind: entry.amount > 0 ? "refund" : "purchase",
      date: entry.date,
      payee: entry.payee,
      memo: entry.memo,
      status: entry.status,
      payerId: entry.payerId,
      shared,
      you: entry.share,
      partner: shared - entry.share,
      change,
      categoryId,
      ...(lines ? { lines } : {}),
      suggestedCategoryId:
        needsCategory && !lines
          ? rememberedSpendingCategory(budget, entry.payee)
          : undefined,
      needsCategory,
      entryId: entry.id,
      shareMode: { mode: "edit" },
      history: entry.history,
    });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  // A former partner's ledger is closed: its shares can't change.
  const frozen = personRole(partner) === "former-partner";
  let balance = 0;
  return rows
    .map((row) => {
      balance += row.change;
      return {
        ...row,
        balance,
        ...(frozen
          ? {
              shareMode: {
                mode: "read" as const,
                reason: "Shares with a former partner are frozen",
              },
            }
          : {}),
      };
    })
    .reverse();
}

// The spending category the viewer last gave this payee, which prefills
// their side of a partner's purchase.
export function rememberedSpendingCategory(
  budget: Pick<Budget, "payeeMemory" | "categories">,
  payee: string,
): string | undefined {
  const memory = budget.payeeMemory?.[payeeKey(payee)];
  if (memory?.kind !== "category") return undefined;
  const category = budget.categories.find(
    (item) => item.id === memory.categoryId,
  );
  return category && spendingCategory(category) ? category.id : undefined;
}

// Writing the ledger: entries follow their source lines.

type EntryFacts = Pick<
  PartnerEntry,
  | "payerId"
  | "source"
  | "date"
  | "payee"
  | "memo"
  | "status"
  | "amount"
  | "share"
>;
export type LedgerWrite = {
  actorId: string;
  operationId: string;
  at?: string;
};

/** The ledger facts of a payer's shared line: all an entry may hold. */
export function lineFacts(
  payerId: string,
  transaction: Transaction,
  line: TransactionLine,
): EntryFacts {
  return {
    payerId,
    source: {
      transactionId: transaction.id,
      lineId: line.id,
      hasPurposeCategory: Boolean(line.categoryId),
      onSplitPurchase: Boolean(transaction.lines),
    },
    date: transaction.date,
    payee: transaction.payee,
    memo: transaction.memo,
    status: transaction.status,
    amount: line.amount,
    share: line.counterpartyShare!.amount,
  };
}

/**
 * Writes an entry's facts, recording what changed in its history. A new
 * entry is created only when it shares something: a line shared with the
 * partner at $0.00 stays private until it has been shared.
 */
export function writeEntry(
  state: AccountingState,
  changes: Changes,
  id: string,
  facts: EntryFacts,
  write: LedgerWrite,
): void {
  const entry = state.partnerEntries?.find((item) => item.id === id);
  const stamp = {
    actorId: write.actorId,
    operationId: write.operationId,
    ...(write.at ? { at: write.at } : {}),
  };
  if (!entry) {
    if (!facts.share) return;
    changes.addPartnerEntry({
      id,
      ...facts,
      history: [{ ...stamp, reason: "created" }],
    });
    return;
  }
  // No memo reads as an empty one.
  const changed = PARTNER_HISTORY_FIELDS.flatMap((field) => {
    const previous = entry[field] ?? "";
    const next = facts[field] ?? "";
    return previous === next ? [] : [{ field, previous, next }];
  });
  const sourceChanged =
    entry.source?.transactionId !== facts.source?.transactionId ||
    entry.source?.lineId !== facts.source?.lineId ||
    entry.source?.hasPurposeCategory !== facts.source?.hasPurposeCategory ||
    entry.source?.onSplitPurchase !== facts.source?.onSplitPurchase;
  if (!changed.length && !entry.removed) {
    if (sourceChanged) changes.partnerEntry(entry).source = facts.source;
    return;
  }
  const tracked = changes.partnerEntry(entry);
  Object.assign(tracked, facts);
  tracked.history.push({
    ...stamp,
    reason: tracked.removed ? "restored" : "updated",
    ...(changed.length ? { changes: changed } : {}),
  });
  delete tracked.removed;
}

function removeEntry(
  changes: Changes,
  entry: PartnerEntry,
  write: LedgerWrite,
): void {
  if (entry.removed) return;
  const tracked = changes.partnerEntry(entry);
  tracked.removed = true;
  tracked.history.push({
    actorId: write.actorId,
    operationId: write.operationId,
    ...(write.at ? { at: write.at } : {}),
    reason: "removed",
  });
}

/**
 * Keeps the entries mirrored from the transactions a command touched equal
 * to their source lines. Runs after every command, so whatever changes a
 * shared line (an edit, a removal, a bank update, a refund) updates both
 * partners' ledgers. A personal ledger holds only its owner's budget, so
 * it mirrors only that budget's lines.
 */
export function synchronizePartnerEntries(
  state: AccountingState,
  changes: Changes,
  write: LedgerWrite,
): void {
  const partnered = isPersonalLedger(state)
    ? state.members.length === 2
    : Object.keys(state.budgets).length === 2;
  if (!partnered) return;
  const budgets = isPersonalLedger(state)
    ? [state.budget]
    : Object.values(state.budgets);
  const bySource = entriesBySource(state.partnerEntries);
  for (const budget of budgets) {
    const partner = partnerAccountOf(budget);
    if (!partner) continue;
    for (const { before, after } of changes.transactionEdits(budget)) {
      const transactionId = (after ?? before)!.id;
      const mirrored = new Set<string>();
      if (after && !after.removed)
        for (const line of partnerLines(after, partner.id)) {
          const sourceId = partnerEntryId(budget.userId, after.id, line.id);
          const id = bySource.get(sourceId)?.id ?? sourceId;
          mirrored.add(id);
          writeEntry(
            state,
            changes,
            id,
            lineFacts(budget.userId, after, line),
            write,
          );
        }
      for (const entry of state.partnerEntries ?? [])
        if (
          entry.payerId === budget.userId &&
          entry.source?.transactionId === transactionId &&
          !mirrored.has(entry.id)
        )
          removeEntry(changes, entry, write);
    }
  }
}
