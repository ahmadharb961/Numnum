-- Nobody follows their own restaurant or their own creator profile: remove any that were saved,
-- and bring the follower counts back in line.
DELETE FROM "restaurant_follows" f
USING "restaurant_staff" s
WHERE s."userId" = f."userId" AND s."restaurantId" = f."restaurantId";

DELETE FROM "creator_follows" f
USING "creators" c
WHERE c."id" = f."creatorId" AND c."userId" = f."userId";

UPDATE "restaurants" r SET "followerCount" = (SELECT count(*) FROM "restaurant_follows" f WHERE f."restaurantId" = r."id");
UPDATE "creators" c SET "followerCount" = (SELECT count(*) FROM "creator_follows" f WHERE f."creatorId" = c."id");
