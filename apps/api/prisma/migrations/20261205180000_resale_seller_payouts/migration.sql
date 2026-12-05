-- Resale seller payouts and the resale fee (2026-12-05). Additive only: a nullable column on ResaleListing and two
-- new tables; no existing row changes. Rollback: rollback.sql in this folder.
-- AlterTable
ALTER TABLE "ResaleListing" ADD COLUMN     "feePercent" DECIMAL(5,2);

-- CreateTable
CREATE TABLE "SellerPayoutAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "payoutMethod" "PayoutMethod" NOT NULL DEFAULT 'BANK_TRANSFER',
    "accountTitle" TEXT NOT NULL,
    "bankName" TEXT,
    "ibanEncrypted" TEXT,
    "ibanLast4" TEXT,
    "walletEncrypted" TEXT,
    "walletLast4" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SellerPayoutAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResaleSellerPayout" (
    "id" TEXT NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "salePrice" DECIMAL(10,2) NOT NULL,
    "feePercent" DECIMAL(5,2) NOT NULL,
    "fee" DECIMAL(10,2) NOT NULL,
    "netAmount" DECIMAL(10,2) NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'SCHEDULED',
    "holdReason" TEXT,
    "payoutMethod" TEXT,
    "destination" TEXT,
    "reference" TEXT,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "processedById" TEXT,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResaleSellerPayout_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SellerPayoutAccount_userId_key" ON "SellerPayoutAccount"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ResaleSellerPayout_purchaseId_key" ON "ResaleSellerPayout"("purchaseId");

-- CreateIndex
CREATE INDEX "ResaleSellerPayout_sellerId_status_idx" ON "ResaleSellerPayout"("sellerId", "status");

-- CreateIndex
CREATE INDEX "ResaleSellerPayout_status_scheduledFor_idx" ON "ResaleSellerPayout"("status", "scheduledFor");

-- AddForeignKey
ALTER TABLE "SellerPayoutAccount" ADD CONSTRAINT "SellerPayoutAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

