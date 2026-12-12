-- Strict entry, paper tickets (src/config/strictEntry.js): an event can ask for an ID check at every entry, and a
-- box-office sale keeps the buyer's CNIC last 4 digits for the printed ticket. Both are additive.

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "idCheckAll" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "BoxOfficeSale" ADD COLUMN     "buyerIdLast4" VARCHAR(4);
