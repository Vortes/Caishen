-- An archived or excluded account (src/domain/account-status.ts). Existing
-- accounts have none, which keeps them active.
ALTER TABLE "Account" ADD COLUMN "inactive" TEXT;
