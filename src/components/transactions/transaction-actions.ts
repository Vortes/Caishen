import type { View } from "~/components/budget/types";
import { partnerAccountOf } from "~/domain/partner-ledger";
import {
  classifyRegisterEntry,
  needsPurchaseCategory,
} from "~/domain/register-entry";
import { bankImportNeedsReview } from "~/lib/bank-import-review";
import { importCategory, importRowId, type BankImport } from "./import-draft";

type Transaction = View["budget"]["transactions"][number];

export type TransactionActions = {
  select: boolean;
  edit: "transaction" | "repayment" | null;
  approve: boolean;
  enter: boolean;
  reject: boolean;
  remove: boolean;
  categorize: boolean;
  share: "edit" | null;
  // Saying which person paid a posted inflow, or that none did.
  repay: boolean;
};

export function transactionNeedsReview(
  view: View,
  item: Transaction | BankImport,
) {
  if (!("kind" in item)) return bankImportNeedsReview(item);
  return (
    !item.reviewed ||
    needsPurchaseCategory(item, view.budget.accounts) ||
    // A settlement with a former partner stays as it was when they parted.
    Boolean(
      item.partnerSettlementId &&
      item.linkedCounterpartyAccountId === partnerAccountOf(view.budget)?.id &&
      !view.partnerSettlements.some(
        (settlement) =>
          settlement.id === item.partnerSettlementId && settlement.confirmed,
      ),
    )
  );
}

export function selectedTransactions(
  view: View,
  imports: BankImport[],
  ids: string[],
) {
  const recorded = new Map(
    view.budget.transactions.map((item) => [item.id, item]),
  );
  const waiting = new Map(imports.map((item) => [importRowId(item), item]));
  return ids.map((rowId) => ({
    rowId,
    transaction: recorded.get(rowId),
    imported: waiting.get(rowId),
  }));
}

export function transactionSelectionActions(
  rows: { id: string; actions: TransactionActions; matched: boolean }[],
) {
  const selected = rows.filter((row) => row.actions.select);
  const single = selected.length === 1 ? selected[0] : undefined;
  const approve = selected
    .filter((row) => row.actions.approve)
    .map((row) => row.id);
  return {
    edit: single?.actions.edit
      ? { id: single.id, kind: single.actions.edit }
      : null,
    approve,
    enter: approve.length
      ? []
      : selected.filter((row) => row.actions.enter).map((row) => row.id),
    reject: selected.filter((row) => row.actions.reject).map((row) => row.id),
    remove: selected.filter((row) => row.actions.remove).map((row) => row.id),
    unmatch: selected.filter((row) => row.matched).map((row) => row.id),
    categorize: selected
      .filter((row) => row.actions.categorize)
      .map((row) => row.id),
    repay: single?.actions.repay ? single.id : null,
  };
}

export function transactionActions(
  view: View,
  item: Transaction | BankImport,
): TransactionActions {
  const entry = classifyRegisterEntry(
    view.budget,
    "kind" in item ? item : { ...item, categoryId: importCategory(view, item) },
  );
  const capabilities = entry.capabilities;
  const actions = {
    enter: capabilities.enter.ok,
    reject: capabilities.reject.ok,
    remove: capabilities.remove.ok,
    categorize: capabilities.categorize.ok,
  };
  if (entry.origin === "import") {
    return {
      select: capabilities.record.ok,
      edit: capabilities.record.ok ? "transaction" : null,
      approve: capabilities.approve.ok,
      ...actions,
      share:
        capabilities.link.ok && capabilities.share.mode !== "none"
          ? capabilities.share.mode
          : null,
      repay: false,
    };
  }
  const edit = entry.fields.repayment
    ? "repayment"
    : capabilities.edit.ok
      ? "transaction"
      : null;
  return {
    select: !entry.transaction.removed,
    edit: entry.transaction.removed ? null : edit,
    approve: transactionNeedsReview(view, item) && capabilities.approve.ok,
    ...actions,
    share: capabilities.share.mode === "none" ? null : capabilities.share.mode,
    repay: capabilities.repay.ok,
  };
}
