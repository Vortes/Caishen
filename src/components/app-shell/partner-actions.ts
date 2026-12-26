import { newId } from "~/components/budget/format";
import { money, type PartnerPurchase } from "./model";
import type { TransactionSaver } from "./transaction-entry";

type Save = TransactionSaver["save"];

export function confirmSettlement(
  save: Save,
  settlementId: string,
  name: string,
) {
  return save(
    { type: "partner.settlement.confirm", id: newId(), settlementId },
    `Confirmed. ${name}’s side is confirmed too.`,
  );
}

export function rejectSettlement(save: Save, settlementId: string) {
  return save(
    { type: "partner.settlement.reject", id: newId(), settlementId },
    "Match rejected. Both bank imports are back in review.",
  );
}

export function categorizePurchase(
  save: Save,
  {
    entryId,
    amount,
    payee,
  }: Pick<PartnerPurchase, "entryId" | "amount" | "payee">,
  categoryId: string,
  label: string | undefined,
) {
  return save(
    { type: "partner.categorize", id: newId(), entryId, categoryId },
    `Your ${money(amount)} of ${payee} is in ${label}. Only you see that.`,
  );
}
