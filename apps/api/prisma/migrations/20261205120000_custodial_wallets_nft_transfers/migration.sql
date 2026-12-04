-- Scope 6 / 6.7 / 6.8: custodial wallets, on-chain NFT state synchronization, transfer invitations, paid resale
-- purchases and waitlist offers. Additive only: no existing table, column or row is changed or removed.

-- CreateEnum
CREATE TYPE "NftSyncAction" AS ENUM ('INVALIDATE', 'MARK_USED');

-- CreateEnum
CREATE TYPE "NftSyncStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "TransferRequestStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'DECLINED', 'EXPIRED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "ResalePurchaseStatus" AS ENUM ('PENDING_PAYMENT', 'PAID', 'TRANSFERRING', 'COMPLETED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "WaitlistOfferStatus" AS ENUM ('OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CLOSED');

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "mintedChainId" INTEGER,
ADD COLUMN     "nftInvalidateReason" TEXT,
ADD COLUMN     "nftInvalidateTxHash" TEXT,
ADD COLUMN     "nftInvalidatedAt" TIMESTAMP(3),
ADD COLUMN     "nftUsedAt" TIMESTAMP(3),
ADD COLUMN     "nftUsedTxHash" TEXT;

-- AlterTable
ALTER TABLE "ResaleListing" ADD COLUMN     "openToAllAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "CheckIn" ADD COLUMN     "chainStatus" TEXT,
ADD COLUMN     "chainDetail" TEXT;

-- CreateTable
CREATE TABLE "CustodialWallet" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "encryptedKey" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustodialWallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NftSyncTask" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "action" "NftSyncAction" NOT NULL,
    "tokenId" INTEGER NOT NULL,
    "contractAddress" TEXT NOT NULL,
    "chainId" INTEGER NOT NULL,
    "reason" TEXT,
    "status" "NftSyncStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "txHash" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "NftSyncTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketTransferRequest" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "fromUserId" TEXT NOT NULL,
    "toUserId" TEXT NOT NULL,
    "status" "TransferRequestStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "txHash" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "TicketTransferRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResalePurchase" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "buyerId" TEXT NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "paymentMethod" "PaymentMethod" NOT NULL,
    "paymentRef" TEXT,
    "paymentTxId" TEXT,
    "status" "ResalePurchaseStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "chainTxHash" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ResalePurchase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WaitlistOffer" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "waitlistId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "WaitlistOfferStatus" NOT NULL DEFAULT 'OFFERED',
    "offeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),

    CONSTRAINT "WaitlistOffer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CustodialWallet_userId_key" ON "CustodialWallet"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CustodialWallet_address_key" ON "CustodialWallet"("address");

-- CreateIndex
CREATE INDEX "NftSyncTask_status_nextAttemptAt_idx" ON "NftSyncTask"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "NftSyncTask_ticketId_action_tokenId_key" ON "NftSyncTask"("ticketId", "action", "tokenId");

-- CreateIndex
CREATE INDEX "TicketTransferRequest_ticketId_status_idx" ON "TicketTransferRequest"("ticketId", "status");

-- CreateIndex
CREATE INDEX "TicketTransferRequest_toUserId_status_idx" ON "TicketTransferRequest"("toUserId", "status");

-- CreateIndex
CREATE INDEX "TicketTransferRequest_fromUserId_status_idx" ON "TicketTransferRequest"("fromUserId", "status");

-- CreateIndex
CREATE INDEX "ResalePurchase_listingId_status_idx" ON "ResalePurchase"("listingId", "status");

-- CreateIndex
CREATE INDEX "ResalePurchase_buyerId_status_idx" ON "ResalePurchase"("buyerId", "status");

-- CreateIndex
CREATE INDEX "WaitlistOffer_listingId_status_idx" ON "WaitlistOffer"("listingId", "status");

-- CreateIndex
CREATE INDEX "WaitlistOffer_userId_status_idx" ON "WaitlistOffer"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "WaitlistOffer_listingId_userId_key" ON "WaitlistOffer"("listingId", "userId");

-- AddForeignKey
ALTER TABLE "CustodialWallet" ADD CONSTRAINT "CustodialWallet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NftSyncTask" ADD CONSTRAINT "NftSyncTask_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketTransferRequest" ADD CONSTRAINT "TicketTransferRequest_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketTransferRequest" ADD CONSTRAINT "TicketTransferRequest_fromUserId_fkey" FOREIGN KEY ("fromUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketTransferRequest" ADD CONSTRAINT "TicketTransferRequest_toUserId_fkey" FOREIGN KEY ("toUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResalePurchase" ADD CONSTRAINT "ResalePurchase_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "ResaleListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResalePurchase" ADD CONSTRAINT "ResalePurchase_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WaitlistOffer" ADD CONSTRAINT "WaitlistOffer_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "ResaleListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WaitlistOffer" ADD CONSTRAINT "WaitlistOffer_waitlistId_fkey" FOREIGN KEY ("waitlistId") REFERENCES "Waitlist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WaitlistOffer" ADD CONSTRAINT "WaitlistOffer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- At most one open transfer invitation per ticket, one in-progress resale purchase per listing and one live
-- waitlist offer per listing (concurrency guards; partial indexes cannot be written in schema.prisma).
CREATE UNIQUE INDEX "TicketTransferRequest_one_open_per_ticket" ON "TicketTransferRequest" ("ticketId") WHERE status IN ('PENDING', 'PROCESSING');
CREATE UNIQUE INDEX "ResalePurchase_one_active_per_listing" ON "ResalePurchase" ("listingId") WHERE status IN ('PENDING_PAYMENT', 'PAID', 'TRANSFERRING');
CREATE UNIQUE INDEX "WaitlistOffer_one_offered_per_listing" ON "WaitlistOffer" ("listingId") WHERE status = 'OFFERED';
