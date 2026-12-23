-- CreateEnum
CREATE TYPE "AdPlacement" AS ENUM ('APP_OPEN', 'FEED', 'RESTAURANTS_TOP');

-- CreateEnum
CREATE TYPE "AdStatus" AS ENUM ('REQUESTED', 'AWAITING_PAYMENT', 'APPROVED', 'PAUSED', 'REJECTED', 'CANCELED');

-- CreateTable
CREATE TABLE "ad_campaigns" (
    "id" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "placement" "AdPlacement" NOT NULL,
    "reelId" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "radiusKm" INTEGER,
    "priceCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" "AdStatus" NOT NULL DEFAULT 'REQUESTED',
    "note" TEXT,
    "rejectReason" TEXT,
    "requestedById" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "paymentSubmittedAt" TIMESTAMP(3),
    "paymentRef" TEXT,
    "paidAt" TIMESTAMP(3),
    "views" INTEGER NOT NULL DEFAULT 0,
    "completes" INTEGER NOT NULL DEFAULT 0,
    "taps" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ad_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ad_campaigns_placement_status_startDate_endDate_idx" ON "ad_campaigns"("placement", "status", "startDate", "endDate");

-- CreateIndex
CREATE INDEX "ad_campaigns_restaurantId_createdAt_idx" ON "ad_campaigns"("restaurantId", "createdAt");

-- AddForeignKey
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_reelId_fkey" FOREIGN KEY ("reelId") REFERENCES "reels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

