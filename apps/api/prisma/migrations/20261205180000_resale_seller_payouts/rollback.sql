-- Rollback of 20261205180000_resale_seller_payouts. Run by hand only, after deciding that the seller payout records
-- (money owed to resale sellers) are no longer needed: this deletes them. Then remove the migration's row from
-- "_prisma_migrations".
DROP TABLE IF EXISTS "ResaleSellerPayout";
DROP TABLE IF EXISTS "SellerPayoutAccount";
ALTER TABLE "ResaleListing" DROP COLUMN IF EXISTS "feePercent";
