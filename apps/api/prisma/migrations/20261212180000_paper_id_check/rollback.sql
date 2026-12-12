-- Rollback of 20261212180000_paper_id_check (run by hand, only after a backup; not applied by prisma).
BEGIN;
ALTER TABLE "Event" DROP COLUMN IF EXISTS "idCheckAll";
ALTER TABLE "BoxOfficeSale" DROP COLUMN IF EXISTS "buyerIdLast4";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261212180000_paper_id_check';
COMMIT;
