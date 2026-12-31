-- Pre-orders: restaurants can take orders for a later time (3 hours to 3 days notice).
ALTER TABLE "restaurants" ADD COLUMN "preorderEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "restaurants" ADD COLUMN "preorderNoticeHours" INTEGER NOT NULL DEFAULT 24;
ALTER TABLE "menu_items" ADD COLUMN "preorderOnly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "orders" ADD COLUMN "scheduledFor" TIMESTAMP(3);
ALTER TABLE "orders" ADD COLUMN "preorderRemindedAt" TIMESTAMP(3);
CREATE INDEX "orders_restaurantId_scheduledFor_idx" ON "orders"("restaurantId", "scheduledFor");
