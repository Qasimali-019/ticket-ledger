-- Rollback of 20261208120000_box_office. Enum values added with ALTER TYPE ... ADD VALUE can't be dropped in
-- PostgreSQL without recreating the type; they are left in place (unused). Run, then delete the migration's row from
-- "_prisma_migrations".
DROP TABLE IF EXISTS "CashHandIn";
DROP TABLE IF EXISTS "BoxOfficeClaim";
DROP TABLE IF EXISTS "BoxOfficeSale";
DROP TABLE IF EXISTS "SalesAgent";
DROP TYPE IF EXISTS "BoxOfficeClaimStatus";
DROP INDEX IF EXISTS "User_boxOfficeCompanyId_key";
ALTER TABLE "User" DROP COLUMN IF EXISTS "boxOfficeCompanyId";
