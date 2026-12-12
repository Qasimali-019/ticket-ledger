-- Strict entry (src/config/strictEntry.js): a sign-in code for new browsers, and the CNIC's last 4 digits for the
-- ID check at the gate. Both are additive: nothing existing changes.

-- AlterEnum
ALTER TYPE "OtpPurpose" ADD VALUE 'NEW_DEVICE';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "idLast4" VARCHAR(4);
