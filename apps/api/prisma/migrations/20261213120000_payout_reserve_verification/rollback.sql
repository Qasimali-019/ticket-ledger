-- Undo 20261213120000_payout_reserve_verification (data in these columns and table is lost)
DROP TABLE IF EXISTS "PayoutReserve";
DROP TYPE IF EXISTS "ReserveStatus";
ALTER TABLE "Payout" DROP COLUMN IF EXISTS "adjustment", DROP COLUMN IF EXISTS "paidAmount", DROP COLUMN IF EXISTS "proofUrl", DROP COLUMN IF EXISTS "reserveAmount";
ALTER TABLE "CompanyFinancialProfile" DROP COLUMN IF EXISTS "depositAttempts", DROP COLUMN IF EXISTS "depositCodeHash", DROP COLUMN IF EXISTS "depositSentAt", DROP COLUMN IF EXISTS "depositSentById", DROP COLUMN IF EXISTS "destinationChangedAt";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261213120000_payout_reserve_verification';
