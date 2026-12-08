-- Box office: in-person cash sales by sales agents, claim codes and cash hand-ins (2026-12-08). Additive only:
-- new enum values, one nullable column on User and four new tables; no existing row changes. Rollback: rollback.sql.
-- CreateEnum
CREATE TYPE "BoxOfficeClaimStatus" AS ENUM ('UNCLAIMED', 'CLAIMED', 'REFUNDED');

-- AlterEnum
ALTER TYPE "OrgRole" ADD VALUE 'SALES_AGENT';

-- AlterEnum
ALTER TYPE "RefundReason" ADD VALUE 'BOX_OFFICE';

-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE 'CASH';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "boxOfficeCompanyId" TEXT;

-- CreateTable
CREATE TABLE "SalesAgent" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "quota" INTEGER NOT NULL,
    "sold" INTEGER NOT NULL DEFAULT 0,
    "tierIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesAgent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BoxOfficeSale" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "buyerName" TEXT NOT NULL,
    "buyerPhone" TEXT NOT NULL,
    "buyerEmail" TEXT,
    "ticketCount" INTEGER NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoxOfficeSale_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BoxOfficeClaim" (
    "id" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "status" "BoxOfficeClaimStatus" NOT NULL DEFAULT 'UNCLAIMED',
    "claimedById" TEXT,
    "claimedAt" TIMESTAMP(3),
    "reprints" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BoxOfficeClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CashHandIn" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "receivedById" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashHandIn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SalesAgent_companyId_idx" ON "SalesAgent"("companyId");

-- CreateIndex
CREATE INDEX "SalesAgent_userId_idx" ON "SalesAgent"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "SalesAgent_eventId_userId_key" ON "SalesAgent"("eventId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "BoxOfficeSale_orderId_key" ON "BoxOfficeSale"("orderId");

-- CreateIndex
CREATE INDEX "BoxOfficeSale_agentId_createdAt_idx" ON "BoxOfficeSale"("agentId", "createdAt");

-- CreateIndex
CREATE INDEX "BoxOfficeSale_eventId_idx" ON "BoxOfficeSale"("eventId");

-- CreateIndex
CREATE INDEX "BoxOfficeSale_companyId_createdAt_idx" ON "BoxOfficeSale"("companyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BoxOfficeClaim_ticketId_key" ON "BoxOfficeClaim"("ticketId");

-- CreateIndex
CREATE UNIQUE INDEX "BoxOfficeClaim_codeHash_key" ON "BoxOfficeClaim"("codeHash");

-- CreateIndex
CREATE INDEX "BoxOfficeClaim_saleId_idx" ON "BoxOfficeClaim"("saleId");

-- CreateIndex
CREATE INDEX "CashHandIn_agentId_idx" ON "CashHandIn"("agentId");

-- CreateIndex
CREATE UNIQUE INDEX "User_boxOfficeCompanyId_key" ON "User"("boxOfficeCompanyId");

-- AddForeignKey
ALTER TABLE "SalesAgent" ADD CONSTRAINT "SalesAgent_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SalesAgent" ADD CONSTRAINT "SalesAgent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoxOfficeSale" ADD CONSTRAINT "BoxOfficeSale_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "SalesAgent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoxOfficeSale" ADD CONSTRAINT "BoxOfficeSale_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoxOfficeClaim" ADD CONSTRAINT "BoxOfficeClaim_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "BoxOfficeSale"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoxOfficeClaim" ADD CONSTRAINT "BoxOfficeClaim_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CashHandIn" ADD CONSTRAINT "CashHandIn_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "SalesAgent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

