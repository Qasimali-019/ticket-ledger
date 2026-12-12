-- Rollback of 20261212120000_strict_entry (run by hand, only after a backup; not applied by prisma).
-- PostgreSQL cannot drop one enum value, so the type is rebuilt without NEW_DEVICE; its codes are removed first.
BEGIN;
DELETE FROM "OtpCode" WHERE "purpose" = 'NEW_DEVICE';
ALTER TYPE "OtpPurpose" RENAME TO "OtpPurpose_old";
CREATE TYPE "OtpPurpose" AS ENUM ('VERIFY_EMAIL', 'RESET_PASSWORD');
ALTER TABLE "OtpCode" ALTER COLUMN "purpose" TYPE "OtpPurpose" USING ("purpose"::text::"OtpPurpose");
DROP TYPE "OtpPurpose_old";
ALTER TABLE "User" DROP COLUMN IF EXISTS "idLast4";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261212120000_strict_entry';
COMMIT;
