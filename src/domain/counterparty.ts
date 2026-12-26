import { isPending } from "./cleared";
import type {
  Budget,
  Category,
  CounterpartyShare,
  Transaction,
  TransactionLine,
} from "./engine";

export function spendingCategory(category: Category): boolean {
  return (
    !category.counterpartyAccountId &&
    !category.pairedAccountId &&
    !category.pairedLoanId
  );
}

export function counterpartyLines(
  transaction: Pick<
    Transaction,
    "id" | "categoryId" | "amount" | "lines" | "counterpartyShare"
  >,
): TransactionLine[] {
  return (
    transaction.lines ??
    (transaction.categoryId || transaction.counterpartyShare
      ? [
          {
            id: transaction.id,
            categoryId: transaction.categoryId,
            amount: transaction.amount,
            counterpartyShare: transaction.counterpartyShare,
          },
        ]
      : [])
  );
}

export function isFullShare(line: {
  amount: number;
  counterpartyShare?: CounterpartyShare | null;
}): boolean {
  return Boolean(
    line.amount && line.counterpartyShare?.amount === Math.abs(line.amount),
  );
}

/** Half is exactly 50/50; the counterparty's half rounds down to the cent. */
export const halfOf = (amount: number) => Math.floor(Math.abs(amount) / 2);

/**
 * How a share was sized against its line: all of it, half of it, or an
 * amount entered for that line.
 */
export type ShareBasis = "half" | "full" | "fixed";

export function shareBasis(line: {
  amount: number;
  counterpartyShare: CounterpartyShare;
}): ShareBasis {
  if (isFullShare(line)) return "full";
  return line.counterpartyShare.amount &&
    line.counterpartyShare.amount === halfOf(line.amount)
    ? "half"
    : "fixed";
}

/**
 * The share a line keeps when its amount becomes `amount`: all of it stays
 * all of it, half stays half, and an entered amount stays as entered, never
 * more than the line.
 */
export function shareAt(
  line: { amount: number; counterpartyShare: CounterpartyShare },
  amount: number,
): CounterpartyShare {
  const basis = shareBasis(line);
  const total = Math.abs(amount);
  return {
    ...line.counterpartyShare,
    amount:
      basis === "full"
        ? total
        : basis === "half"
          ? halfOf(total)
          : Math.min(line.counterpartyShare.amount, total),
  };
}

export function shareContribution(
  amount: number,
  share?: Pick<CounterpartyShare, "amount">,
): number {
  return share ? -Math.sign(amount) * share.amount : 0;
}

export function countsInRegister(transaction: Transaction, cutoff?: string) {
  return (
    !transaction.removed &&
    (!cutoff || transaction.date <= cutoff) &&
    !(isPending(transaction) && transaction.amount > 0)
  );
}

export type CounterpartyRegisterEntry = {
  id: string;
  transactionId: string;
  lineId?: string;
  accountId: string;
  cashAccountId: string;
  date: string;
  payee: string;
  amount: number;
  kind: "share" | "refund" | "repayment";
};

export function counterpartyRegisterEntries(
  budget: Budget,
  filter: {
    accountId?: string;
    cutoff?: string;
  } = {},
): CounterpartyRegisterEntry[] {
  return budget.transactions
    .flatMap((transaction): CounterpartyRegisterEntry[] => {
      if (!countsInRegister(transaction, filter.cutoff)) return [];
      if (transaction.linkedCounterpartyAccountId)
        return [
          {
            id: `${transaction.id}:repayment`,
            transactionId: transaction.id,
            accountId: transaction.linkedCounterpartyAccountId,
            cashAccountId: transaction.accountId,
            date: transaction.date,
            payee: transaction.payee,
            amount: -transaction.amount,
            kind: "repayment",
          },
        ];
      return counterpartyLines(transaction).flatMap((line) =>
        line.counterpartyShare
          ? [
              {
                id: `${transaction.id}:${line.id}`,
                transactionId: transaction.id,
                lineId: line.id,
                accountId: line.counterpartyShare.accountId,
                cashAccountId: transaction.accountId,
                date: transaction.date,
                payee: transaction.payee,
                amount: shareContribution(line.amount, line.counterpartyShare),
                kind: transaction.amount > 0 ? "refund" : "share",
              },
            ]
          : [],
      );
    })
    .filter(
      (entry) => !filter.accountId || entry.accountId === filter.accountId,
    );
}
