# numnum: reel video delivery, technical brief (25 Dec 2026)

## The app
- Next.js 15 app on Hostinger (Node, behind Hostinger's CDN "hcdn"). The iPhone and Android apps are
  Capacitor web views that load https://numnum.me.
- Reels: vertical videos, 10–60 s. Feed = vertical swipe, one `<video>` per reel; the reel on screen
  plus the next 1–2 are loaded ahead (hls.js on Android/desktop, native HLS on iPhone).

## The problem
On some Lebanese home Wi-Fi (seen on FarahNet/Ogero lines, evenings), reels take 5–15 s to start or
never start, while TikTok/Instagram are instant on the same Wi-Fi. On 4G the same reels start in ~0.25 s.

## Measurements (from the owner's iPhone, real playback timings the app records)
| Source | Network | Result |
|---|---|---|
| Cloudflare Stream HLS (720p ~3.4 Mbps, 4 s segments, separate audio) | FarahNet Wi-Fi | 1 of 7 reels started (6.4 s); dropped to 360p and still stalled |
| Light MP4 on numnum.me (720p, H.264 High, ~1.6 Mbps, 1 s GOP, faststart, AAC 96k) | same Wi-Fi, different moments | sometimes 0.25 s starts, sometimes nothing for 8–14 s |
| Light MP4 on numnum.me | 4G | 0.25 s when preloaded, 1–1.5 s when partly preloaded |

- fast.com shows 120 Mbps on that Wi-Fi, but fast.com measures to Netflix caches inside the ISP.
- speed.cloudflare.com on that Wi-Fi: server location **Beirut**, network FARAHNET ISP (AS43019).

## Diagnosis
- The ISP's international capacity is congested at night. TikTok, Instagram and Netflix have caches
  inside Lebanese ISPs, so they don't use that link; numnum's videos (Cloudflare Stream storage,
  Hostinger) come from abroad.
- Cloudflare's Beirut point of presence is reachable from this ISP, but Cloudflare Stream only keeps
  popular videos at the edge; numnum's low-view reels are fetched from Stream storage abroad on each play.
- Hostinger: the app server also serves the MP4s, and video stalls while a new version is being built
  and deployed on the same machine.

## Proposal
Serve the light MP4s from Cloudflare R2 through a Cloudflare-proxied custom domain (a separate domain
such as numnumvideo.com, bought in the same Cloudflare account; numnum.me's DNS is not on Cloudflare).
- .mp4 is cached by Cloudflare's CDN by default; a Cache Rule sets "cache everything, edge TTL 1 year"
  (files are content-addressed and never change). Once a reel is played in Lebanon it's served from the
  Beirut PoP, not over the international link.
- Video through Cloudflare's CDN is allowed when the files are stored in R2.
- R2: 10 GB storage free, no egress fees.
- Upload pipeline: the uploader's phone already makes the light MP4 (WebCodecs, 720p ~2 Mbps, 1 s GOP,
  faststart). The numnum server would put it in R2 (S3 API, keys in Hostinger's environment); the
  existing 25 reels are copied once.
- Fallback: if the light file fails, play the Cloudflare Stream copy (kept as today).
- Player: keep the next reel warming (iPhone Safari needs a short muted play to start downloading).

## Open risks to check
- The first view of a reel in Lebanon still crosses the international link (cache miss). Possible
  mitigations: R2 location hint "Eastern Europe", Tiered Cache, pre-warming each new reel from a
  Lebanese connection.
- Low-traffic PoPs may evict rarely watched files.
- Whether FarahNet/Ogero keep reaching the Beirut PoP (Cloudflare decides routing per ISP).

## Alternatives considered
- Bunny.net CDN or Bunny Stream: PoPs in the region, cheap. No guarantee of a PoP inside Lebanese ISPs.
- Moving numnum.me's DNS to Cloudflare (free plan) and proxying the whole site: also caches /light
  files at Beirut, but touches the live site and apps.
- Native video player in the apps (needs App Store / Play builds): doesn't fix a congested network link.
