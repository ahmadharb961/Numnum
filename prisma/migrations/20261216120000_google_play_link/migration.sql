-- numnum is live on Google Play: fill in the store link (Admin → Settings → Store apps) if it's still
-- empty. The App Store link and any link an admin saved stay as they are.
INSERT INTO "platform_settings" ("key", "value", "updatedAt")
VALUES ('appLinks', '{"android": "https://play.google.com/store/apps/details?id=me.numnum.app"}'::jsonb, now())
ON CONFLICT ("key") DO UPDATE
SET "value" = jsonb_set("platform_settings"."value"::jsonb, '{android}', '"https://play.google.com/store/apps/details?id=me.numnum.app"'),
    "updatedAt" = now()
WHERE COALESCE("platform_settings"."value"->>'android', '') = '';
