-- CreateTable
CREATE TABLE "visitors" (
    "deviceKey" TEXT NOT NULL,
    "userId" TEXT,
    "platform" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visitors_pkey" PRIMARY KEY ("deviceKey")
);

-- CreateTable
CREATE TABLE "visit_days" (
    "day" TEXT NOT NULL,
    "deviceKey" TEXT NOT NULL,
    "isNew" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visit_days_pkey" PRIMARY KEY ("day","deviceKey")
);

-- CreateIndex
CREATE INDEX "visitors_lastSeenAt_idx" ON "visitors"("lastSeenAt");

-- CreateIndex
CREATE INDEX "visit_days_day_idx" ON "visit_days"("day");

