-- AlterTable
ALTER TABLE "reels" ADD COLUMN "skipCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "reel_skips" (
    "id" BIGSERIAL NOT NULL,
    "reelId" TEXT NOT NULL,
    "viewerKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reel_skips_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reel_skips_viewerKey_createdAt_idx" ON "reel_skips"("viewerKey", "createdAt");

-- CreateIndex
CREATE INDEX "reel_skips_createdAt_idx" ON "reel_skips"("createdAt");
