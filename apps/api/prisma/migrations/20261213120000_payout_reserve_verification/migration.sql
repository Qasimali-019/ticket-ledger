-- CreateEnum
CREATE TYPE "ReserveStatus" AS ENUM ('HELD', 'DUE', 'PAID', 'USED_UP', 'ON_HOLD');

-- AlterTable
ALTER TABLE "CompanyFinancialProfile" ADD COLUMN     "depositAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "depositCodeHash" TEXT,
ADD COLUMN     "depositSentAt" TIMESTAMP(3),
ADD COLUMN     "depositSentById" TEXT,
ADD COLUMN     "destinationChangedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Payout" ADD COLUMN     "adjustment" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "paidAmount" DECIMAL(12,2),
ADD COLUMN     "proofUrl" TEXT,
ADD COLUMN     "reserveAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "PayoutReserve" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "payoutId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "netAtPayout" DECIMAL(12,2) NOT NULL,
    "deducted" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "carriedOver" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "carriedToPayoutId" TEXT,
    "status" "ReserveStatus" NOT NULL DEFAULT 'HELD',
    "holdReason" TEXT,
    "releaseOn" TIMESTAMP(3) NOT NULL,
    "payableOn" TIMESTAMP(3) NOT NULL,
    "paidAmount" DECIMAL(12,2),
    "reference" TEXT,
    "proofUrl" TEXT,
    "paidAt" TIMESTAMP(3),
    "processedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayoutReserve_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PayoutReserve_payoutId_key" ON "PayoutReserve"("payoutId");

-- CreateIndex
CREATE INDEX "PayoutReserve_companyId_status_idx" ON "PayoutReserve"("companyId", "status");

-- CreateIndex
CREATE INDEX "PayoutReserve_status_payableOn_idx" ON "PayoutReserve"("status", "payableOn");

