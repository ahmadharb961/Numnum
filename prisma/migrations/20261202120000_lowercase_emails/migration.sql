-- Login emails are saved in lowercase. Any account saved with capital letters (from before, or
-- added outside the app) is lowercased, unless that would clash with another account.
UPDATE "users" u SET "email" = lower(u."email")
WHERE u."email" <> lower(u."email")
  AND NOT EXISTS (SELECT 1 FROM "users" o WHERE o."email" = lower(u."email") AND o."id" <> u."id");
