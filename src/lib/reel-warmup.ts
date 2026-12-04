import { preconnect, preload } from "react-dom";
import { playableSrc } from "./video-src";

type FirstReel = { videoUrl?: string | null; posterUrl?: string | null } | undefined;

/**
 * Server-side, while the page is still streaming: open the connection to the video host
 * (Cloudflare), fetch the first reel's cover with top priority and request its playlist, so the
 * first reel shows and starts without waiting on extra round trips.
 */
export function warmUpFirstReel(first: FirstReel) {
  const videoOrigin = first?.videoUrl?.match(/^https:\/\/[^/]+/)?.[0];
  if (videoOrigin) preconnect(videoOrigin, { crossOrigin: "anonymous" });
  if (first?.posterUrl) preload(first.posterUrl, { as: "image", fetchPriority: "high" });
  // The first reel's playlist itself is requested by firstReelBootScript, with the exact URL the
  // player uses (it depends on the phone's reported speed, which only the phone knows).
}

/**
 * The reel the page opens on plays from its single MP4 file when it has one (one request, plays as
 * it arrives, on every phone) instead of the HLS playlist chain (4–5 round trips before the first
 * frame). The other reels stay on HLS, whose quality adapts to the connection.
 */
export function startFromFile<T extends { videoUrl?: string | null; mp4Url?: string | null }>(list: T[], index: number, saved = false): T[] {
  const r = list[index];
  // Only for a reel kept on this phone (it plays from there): the MP4 file is the full-quality copy,
  // too heavy to stream on a slow line for camera-quality uploads (HLS adapts the quality instead).
  if (!saved || !r?.mp4Url) return list;
  return list.map((x, i) => (i === index ? { ...x, videoUrl: x.mp4Url } : x));
}

/**
 * Inline script for the page HTML: starts the first reel in a <video> before the app has even
 * loaded (TikTok/Instagram web do the same); the feed adopts this very element (see video-pool),
 * so nothing is fetched twice. It plays muted until the first frame arrives, then waits at 0:00.
 *  - `saved`: this reel is kept on the phone (see lib/warm-reels): it plays from there, with no
 *    download at all; if it's gone, from its MP4 file.
 *  - a reel with an MP4 file: plays from it, on every phone.
 *  - otherwise HLS: iPhones play it here natively; hls.js browsers just fetch the playlist early.
 */
export function firstReelBootScript(first: FirstReel & { id?: string; mp4Url?: string | null }, index: number, opts: { saved?: boolean } = {}): string {
  // Marks the page as a reel page from its first bytes: the bottom menu and prompts render before
  // the feed itself and must already know to wait for the first reel (see feed-ready).
  const flag = "window.__nnFeedPage=true;";
  if (!first?.videoUrl) return flag;
  const saved = !!(opts.saved && first.id && first.mp4Url);
  // The reel's own address, and the one a <video> plays by itself (iPhones: numnum's playlist copy
  // that starts at a light quality; see video-src).
  const raw = saved ? first.mp4Url! : first.videoUrl;
  const base = playableSrc(raw);
  return `${flag}(function(){try{var raw=${JSON.stringify(raw)},s=${JSON.stringify(base)},id=${JSON.stringify(first.id ?? "")},saved=${saved};var v=document.createElement("video");if(/\\.m3u8(\\?|$)/.test(raw)&&!v.canPlayType("application/vnd.apple.mpegurl")){try{fetch(raw,{mode:"cors",credentials:"omit",priority:"high"}).catch(function(){})}catch(e){}return}v.muted=true;v.defaultMuted=true;v.playsInline=true;v.setAttribute("playsinline","");v.setAttribute("webkit-playsinline","");v.setAttribute("muted","");v.loop=true;v.preload="auto";v.style.cssText="position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none";v.setAttribute("data-nn-for",s);document.body.appendChild(v);var w=window.__nnFirst={src:s,v:v,i:${index},taken:false,id:id,saved:false};var b=function(){v.removeEventListener("timeupdate",b);if(!w.taken){v.pause();try{v.currentTime=0}catch(e){}}};v.addEventListener("timeupdate",b);var go=function(u,fromPhone){if(v.getAttribute("src")&&v.src!==s)return;if(fromPhone)w.saved=true;v.src=u;var p=v.play();if(p&&p.catch)p.catch(function(){})};if(saved&&window.caches){caches.open("${"nn-warm-v1"}").then(function(c){return c.match("/__warm/"+id)}).then(function(r){return r?r.blob():null}).then(function(x){if(x&&x.size>10000)go(URL.createObjectURL(x),true);else go(s)}).catch(function(){go(s)})}else go(s)}catch(e){}})();`;
}
