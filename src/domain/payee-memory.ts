import type { Changes } from "./changes";
import type {
  Budget,
  CounterpartyShare,
  PayeeMemory,
  RememberedShare,
  Transaction,
} from "./engine";
import { READY_TO_ASSIGN } from "./transfers";
import { halfOf, isFullShare, shareBasis } from "./counterparty";
import { personNamed } from "./person-name";
import { personRole } from "./person-role";

// Payee memory, like YNAB's memorized payee category: the user's most recent
// categorization of each payee prefills that payee's new bank imports and
// new entries. It is stored (PayeeMemory rows) rather than derived, because
// "most recent" means the last time the user categorized the payee, which
// transaction history doesn't order.

/**
 * The payee's key in memory: letters and digits only, lowercased, so
 * "Trader Joe’s", "Trader Joe's", and "TRADER JOES" are one payee. Empty
 * when the payee has no letters or digits.
 */
export function payeeKey(payee: string): string {
  return payee
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * The payees of the budget's purchases, refunds and income, most recent
 * first and each once: what a payee field suggests.
 */
export function earlierPayees(budget: Pick<Budget, "transactions">): string[] {
  return [
    ...new Set(
      budget.transactions
        .filter(
          (item) =>
            !item.removed &&
            ["purchase", "refund", "income"].includes(item.kind),
        )
        .sort((a, b) => b.date.localeCompare(a.date))
        .map((item) => item.payee),
    ),
  ];
}

/**
 * The category a payee's memory prefills for a transaction in this account,
 * READY_TO_ASSIGN for Ready to Assign, or undefined when the payee has no
 * memory that fits. Ready to Assign fits only money coming into a cash
 * account, or an entry in one whose amount isn't known yet. A tracking
 * or People account takes no remembered category.
 */
export function rememberedCategory(
  budget: Budget,
  {
    payee,
    accountId,
    amount,
  }: { payee: string; accountId: string; amount?: number },
): string | undefined {
  const account = budget.accounts.find((item) => item.id === accountId);
  const memory = budget.payeeMemory?.[payeeKey(payee)];
  if (
    !account ||
    (account.kind !== "cash" && account.kind !== "credit") ||
    !memory
  )
    return undefined;
  if (memory.kind === "readyToAssign")
    return account.kind === "cash" && (amount === undefined || amount > 0)
      ? READY_TO_ASSIGN
      : undefined;
  const category = budget.categories.find(
    (item) => item.id === memory.categoryId,
  );
  return category &&
    !category.pairedAccountId &&
    !category.pairedLoanId &&
    !category.counterpartyAccountId
    ? category.id
    : undefined;
}

/** A payee that is one person's name defaults to their full outflow. */
export function reimbursementShareForPayee(
  budget: Budget,
  {
    payee,
    accountId,
    amount,
  }: { payee: string; accountId: string; amount?: number },
): CounterpartyShare | undefined {
  const account = budget.accounts.find((item) => item.id === accountId);
  if (
    !account ||
    (account.kind !== "cash" && account.kind !== "credit") ||
    amount === undefined ||
    amount >= 0
  )
    return undefined;
  const person = personNamed(budget.accounts, payee);
  return person &&
    budget.categories.some((item) => item.counterpartyAccountId === person.id)
    ? { accountId: person.id, amount: Math.abs(amount) }
    : undefined;
}

// The purchase amount a share remembered before memory kept it was sized
// on, read from the payee's purchases that still carry the share: the one
// it is half of, else the only amount among them.
function sizedOnBefore(
  budget: Budget,
  key: string,
  share: CounterpartyShare,
): number | undefined {
  const amounts = [
    ...new Set(
      budget.transactions
        .filter(
          (item) =>
            !item.removed &&
            item.counterpartyShare?.accountId === share.accountId &&
            item.counterpartyShare.amount === share.amount &&
            payeeKey(item.payee) === key,
        )
        .map((item) => Math.abs(item.amount)),
    ),
  ];
  return (
    amounts.find((amount) => halfOf(amount) === share.amount) ??
    (amounts.length === 1 ? amounts[0] : undefined)
  );
}

// What a share sized on a purchase of `of` comes to on one of `total`: half
// stays half, and an entered amount fits only the same amount again.
function sizedLike(
  share: CounterpartyShare,
  of: number | undefined,
  total: number,
): number {
  if (of === undefined) return 0;
  if (shareBasis({ amount: of, counterpartyShare: share }) === "half")
    return halfOf(total);
  return of === total ? share.amount : 0;
}

/**
 * The person's default or remembered share for an owned spending account,
 * sized for this amount the way it was sized last time: all of it stays all
 * of it, half stays half, and an amount entered for one purchase fits only
 * another of the same amount. Nothing until there is an amount to size.
 */
export function rememberedCounterpartyShare(
  budget: Budget,
  {
    payee,
    accountId,
    amount,
  }: { payee: string; accountId: string; amount?: number },
): CounterpartyShare | undefined {
  const person = reimbursementShareForPayee(budget, {
    payee,
    accountId,
    amount,
  });
  if (person) return person;
  const account = budget.accounts.find((item) => item.id === accountId);
  const key = payeeKey(payee);
  const memory = budget.payeeMemory?.[key];
  if (
    !account ||
    (account.kind !== "cash" && account.kind !== "credit") ||
    (memory?.kind !== "category" && memory?.kind !== "share") ||
    (memory.kind === "category" &&
      !rememberedCategory(budget, { payee, accountId, amount })) ||
    amount === undefined ||
    amount >= 0
  )
    return undefined;
  if (!memory.counterpartyShare) return undefined;
  const { of, ...share } = memory.counterpartyShare;
  const counterparty = budget.accounts.find(
    (item) => item.id === share.accountId,
  );
  const role = counterparty && personRole(counterparty);
  if (role !== "person" && role !== "partner") return undefined;
  const total = Math.abs(amount);
  const sized =
    memory.kind === "share"
      ? total
      : sizedLike(share, of ?? sizedOnBefore(budget, key, share), total);
  return sized ? { ...share, amount: sized } : undefined;
}

// A transaction's share as memory keeps it: with the amount it was sized on.
const remembered = (transaction: Transaction): RememberedShare => ({
  ...transaction.counterpartyShare!,
  of: Math.abs(transaction.amount),
});

// What memory would hold for a transaction's categorization, or undefined
// when it isn't one memory keeps. Split transactions never replace memory.
function categorization(
  budget: Budget,
  transaction: Transaction | undefined,
): (PayeeMemory & { key: string }) | undefined {
  if (
    !transaction ||
    transaction.removed ||
    (transaction.lines?.length ?? 0) > 1 ||
    !["purchase", "refund", "income"].includes(transaction.kind)
  )
    return undefined;
  const account = budget.accounts.find(
    (item) => item.id === transaction.accountId,
  );
  const key = payeeKey(transaction.payee);
  if (
    !account ||
    (account.kind !== "cash" && account.kind !== "credit") ||
    !key
  )
    return undefined;
  if (isFullShare(transaction))
    return {
      key,
      payee: transaction.payee,
      kind: "share",
      counterpartyShare: remembered(transaction),
    };
  if (transaction.categoryId) {
    const category = budget.categories.find(
      (item) => item.id === transaction.categoryId,
    );
    if (
      !category ||
      category.pairedAccountId ||
      category.pairedLoanId ||
      category.counterpartyAccountId
    )
      return undefined;
    return {
      key,
      payee: transaction.payee,
      kind: "category",
      categoryId: transaction.categoryId,
      ...(transaction.counterpartyShare
        ? { counterpartyShare: remembered(transaction) }
        : {}),
    };
  }
  return transaction.kind === "income"
    ? { key, payee: transaction.payee, kind: "readyToAssign" }
    : undefined;
}

const sameShare = (
  a: RememberedShare | undefined,
  b: RememberedShare | undefined,
) =>
  a?.accountId === b?.accountId && a?.amount === b?.amount && a?.of === b?.of;

// Whether two shares were chosen alike: with the same person and sized the
// same way, so that only the purchase's amount tells them apart.
function sameChoice(
  a: RememberedShare | undefined,
  b: RememberedShare | undefined,
): boolean {
  if (!a || !b) return a === b;
  const basis = (share: RememberedShare) =>
    shareBasis({ amount: share.of ?? 0, counterpartyShare: share });
  return (
    a.accountId === b.accountId &&
    basis(a) === basis(b) &&
    (basis(a) !== "fixed" || a.amount === b.amount)
  );
}

const same = (a: PayeeMemory, b: PayeeMemory) =>
  a.payee === b.payee &&
  a.kind === b.kind &&
  a.categoryId === b.categoryId &&
  sameShare(a.counterpartyShare, b.counterpartyShare);

/**
 * Remembers each categorization a user's command set or changed: a
 * transaction that is new, or whose payee, category, or share changed.
 * Approving, removing, or changing only an amount or date keeps memory.
 */
export function rememberCategorizations(
  budget: Budget,
  changes: Changes,
  explicitCategorization = false,
): void {
  for (const { before, after } of changes.transactionEdits(budget)) {
    const next = categorization(budget, after);
    if (!next) continue;
    const previous = categorization(budget, before);
    if (
      !explicitCategorization &&
      previous?.key === next.key &&
      previous.kind === next.kind &&
      previous.categoryId === next.categoryId &&
      sameChoice(previous.counterpartyShare, next.counterpartyShare)
    )
      continue;
    const { key, ...memory } = next;
    const current = budget.payeeMemory?.[key];
    if (current && same(current, memory)) continue;
    changes.payeeMemory(budget, key)[key] = memory;
  }
}
