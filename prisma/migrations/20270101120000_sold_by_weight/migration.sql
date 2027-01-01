-- Dishes sold by weight: a price per kg and the weights the customer can pick.
ALTER TABLE "menu_items" ADD COLUMN "soldByWeight" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "menu_items" ADD COLUMN "weightGrams" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
