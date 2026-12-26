import type { Account, Budget, Command, Transaction } from "./engine";

export function isTransfer(transaction: Pick<Transaction, "kind">) {
  return transaction.kind === "transfer" || transaction.kind === "card-payment";
}

// Budgets nothing changes any more, with their linked transactions by link
// once something looks one up. A register classifies every transfer, and
// reading every transaction for each made that quadratic.
const settled = new WeakMap<object, Map<string, Transaction[]> | null>();

/**
 * The budget as a projection holds it: the ledger's own records in lists of
 * the projection's own. Nothing changes it afterwards, so transfers in it
 * are found by their link.
 */
export function settledBudget(budget: Budget): Budget {
  const copy = Object.fromEntries(
    Object.entries(budget).map(([key, value]: [string, unknown]) => [
      key,
      Array.isArray(value) ? [...(value as unknown[])] : value,
    ]),
  ) as Budget;
  settled.set(copy, null);
  return copy;
}

export function indexTransfers(transactions: Transaction[]) {
  const links = new Map<string, Transaction[]>();
  for (const item of transactions) {
    if (!item.linkedId || item.removed || !isTransfer(item)) continue;
    const found = links.get(item.linkedId);
    if (found) found.push(item);
    else links.set(item.linkedId, [item]);
  }
  return links;
}

function linked(
  budget: Pick<Budget, "transactions">,
  linkedId: string,
): Transaction[] {
  if (!settled.has(budget)) return budget.transactions;
  let links = settled.get(budget);
  if (!links) {
    links = indexTransfers(budget.transactions);
    settled.set(budget, links);
  }
  return links.get(linkedId) ?? [];
}

export function transferCounterparts(
  budget: Pick<Budget, "transactions">,
  transaction: Transaction,
) {
  const { linkedId } = transaction;
  if (!isTransfer(transaction) || !linkedId) return [];
  return linked(budget, linkedId).filter(
    (item) =>
      !item.removed &&
      item.id !== transaction.id &&
      isTransfer(item) &&
      item.linkedId === linkedId,
  );
}

export function transferImportCommand(
  budget: Pick<Budget, "transactions">,
  transaction: Transaction,
  fact: { id: string; date: string; amount: number; providerId: string },
): Extract<Command, { type: "transaction.upsert" }> | undefined {
  const counterparts = transferCounterparts(budget, transaction);
  if (counterparts.length !== 1) return undefined;
  return {
    type: "transaction.upsert",
    ...fact,
    transactionId: transaction.id,
    revision: transaction.revision + 1,
    accountId: transaction.accountId,
    transferAccountId: counterparts[0]!.accountId,
    payee: transaction.payee,
    expenseMonth: transaction.expenseMonth,
    categoryId: transaction.categoryId ?? READY_TO_ASSIGN,
    status: "posted",
    cleared: true,
  };
}

export function transferDirection(
  account: Account,
  other: Account,
  amount: number,
) {
  const sending = amount < 0 ? account : other;
  const receiving = amount < 0 ? other : account;
  return {
    sending,
    receiving,
    kind:
      sending.kind === "cash" && receiving.kind === "credit"
        ? "card-payment"
        : "transfer",
  } as const;
}

export function transferPayee(
  account: Account,
  other: Account,
  amount: number,
) {
  const { kind } = transferDirection(account, other, amount);
  return `${kind === "card-payment" ? "Payment" : "Transfer"} ${amount < 0 ? "to" : "from"} ${other.name}`;
}

export function registerPayee(budget: Budget, transaction: Transaction) {
  const counterpart = transferCounterparts(budget, transaction)[0];
  if (counterpart) {
    const account = budget.accounts.find(
      (item) => item.id === transaction.accountId,
    );
    const other = budget.accounts.find(
      (item) => item.id === counterpart.accountId,
    );
    if (account && other)
      return transferPayee(account, other, transaction.amount);
  }
  if (transaction.kind === "loan-payment") {
    const loan = budget.loans.find((item) =>
      item.payments.some((payment) => payment.id === transaction.linkedId),
    );
    if (loan) return `Payment to ${loan.name}`;
  }
  return transaction.payee;
}

export const READY_TO_ASSIGN = "__ready_to_assign__";

export function transferNeedsCategory(account: Account, other: Account) {
  return (account.kind === "tracking") !== (other.kind === "tracking");
}
