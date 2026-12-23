-- CreateIndex
CREATE INDEX "notifications_restaurantId_audience_createdAt_idx" ON "notifications"("restaurantId", "audience", "createdAt");

