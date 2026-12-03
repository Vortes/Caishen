-- The user's note on a transaction, which a shared purchase's entry carries
-- for both partners. Existing rows have none.
ALTER TABLE "Transaction" ADD COLUMN "memo" TEXT;
ALTER TABLE "PartnerEntry" ADD COLUMN "memo" TEXT;
ALTER TABLE "FormerPartnerEntry" ADD COLUMN "memo" TEXT;
