-- The first 25 reels: play the main playlist that declares 720p cautiously (hls/<id>/m.m3u8, see
-- lib/hls-master.ts), so phones on a shaky line stay at 480p instead of freezing at 720p. A new
-- name, because the old playlist is cached for a year by Cloudflare and by phones.
UPDATE "reels"
SET "mp4Url" = regexp_replace("mp4Url", '/master\.m3u8$', '/m.m3u8')
WHERE "mp4Url" ~ '^https://v\.oviff\.com/hls/[a-f0-9]{32}/master\.m3u8$'
  AND substring("mp4Url" from '/hls/([a-f0-9]{32})/') IN ('0040e259e7f8f22f696dbced35698d52', '06fcd7958ad6eebacab278c55737e976', '089d871f2fcebc1ff2e7e1f3acbce301', '1a574057225b19b2a0626403bff035e5', '3a4141c5be719e48ef07c6fea03571b3', '4699c4396223bd2e68965eca6a8985f6', '4882d27d7cc2d1232ca2811aa1e2ebb7', '49c0e07f574c44b3bd83f4c85c2372bd', '56e50001273804fe52dfad9958ac9dcf', '5c5a3d2f4da4a759cf025fd3babe826b', '5dd4f5454d569c0a4dc140e8044b132b', '5e356debfe54405f4d86711d06e7b4ef', '6968715177da9ba6ab93164d51f9c393', '6da1ee514d71d148061ae0ad6ebb197e', '791dddd412e735d232fe40a660fa8868', '792b71dee373b074e8d191f5efb0f645', '7b8e2656f63b57d39ea01426dce55200', '89c55823f20c76bb78894d38509ae132', '91413428a4486f96aa3fc7d01ccfa3c4', '918d01278c3c92da10679cc3650b5ce6', 'a876b70a888d5bc4a9f8e04a9851fa9e', 'b3be24cd19883ff0f6fbce10c51a6a6f', 'bd27c6bfb8ef761bee64127ba433f4fc', 'd667ad0c113efec02b473859374da054', 'ddf5e9b969819c70ace8fda56e246312');
