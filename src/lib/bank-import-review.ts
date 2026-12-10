import {
  importEligibilityIssue,
  type ImportEligibility,
} from "~/domain/register-entry";

export function bankImportNeedsReview(item: {
  eligibility: ImportEligibility;
  accountId: string | null;
  pending: boolean;
  removed: boolean;
  needsMatchReview: boolean;
  error: string | null;
  // A card payment's side that waits for its other, pending side to post,
  // when the payment records itself.
  cardPaymentAccountId?: string;
}): boolean {
  return (
    Boolean(importEligibilityIssue(item.eligibility)) ||
    (!item.pending && !item.cardPaymentAccountId) ||
    !item.accountId ||
    item.removed ||
    item.needsMatchReview ||
    Boolean(item.error)
  );
}
