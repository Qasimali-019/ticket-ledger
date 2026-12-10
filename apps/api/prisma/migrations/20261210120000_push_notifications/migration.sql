-- Phone notifications for the gate staff app (services/pushService.js, services/gateNotices.js).
-- New tables only; nothing existing changes.

-- CreateTable
CREATE TABLE "PushDevice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GateTrafficAlert" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "gateId" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "ratePerHour" INTEGER NOT NULL,
    "capacityPerHour" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GateTrafficAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PushDevice_token_key" ON "PushDevice"("token");

-- CreateIndex
CREATE INDEX "PushDevice_userId_idx" ON "PushDevice"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "GateTrafficAlert_gateId_slot_key" ON "GateTrafficAlert"("gateId", "slot");

-- CreateIndex
CREATE INDEX "GateTrafficAlert_eventId_createdAt_idx" ON "GateTrafficAlert"("eventId", "createdAt");

-- AddForeignKey
ALTER TABLE "PushDevice" ADD CONSTRAINT "PushDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GateTrafficAlert" ADD CONSTRAINT "GateTrafficAlert_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
