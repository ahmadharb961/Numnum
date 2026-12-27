import { markWentToBackground } from "./video-src";

// Leaving numnum for another app and coming back.
//
// In a browser the page fires "visibilitychange". Inside the iPhone and Android apps (Capacitor) it
// often doesn't: the app sends "pause" and "resume" on the document instead (Dec 27: reels stayed
// frozen in the app after coming back because only "visibilitychange" was listened to). Listen to
// all of them; "back" fires at most once per return.
export function onAppLeaveReturn(leave: () => void, back: (how: string) => void): () => void {
  let away = false;
  const goAway = () => {
    if (away) return;
    away = true;
    markWentToBackground();
    leave();
  };
  const comeBack = (e?: Event | string) => {
    if (!away || document.visibilityState === "hidden") return;
    away = false;
    back(typeof e === "string" ? e : (e?.type ?? "?"));
  };
  const vis = (e: Event) => (document.visibilityState === "hidden" ? goAway() : comeBack(e));
  document.addEventListener("visibilitychange", vis);
  document.addEventListener("pause", goAway);
  document.addEventListener("resume", comeBack);
  window.addEventListener("pagehide", goAway);
  window.addEventListener("pageshow", comeBack);
  // No event at all (some app versions): the page's timers stop while the app is in the background,
  // so a heartbeat that arrives seconds late means numnum was away and is back.
  let last = Date.now();
  const beat = window.setInterval(() => {
    const now = Date.now();
    if (now - last > 3000 && document.visibilityState !== "hidden") {
      goAway();
      comeBack("timer");
    }
    last = now;
  }, 1000);
  return () => {
    window.clearInterval(beat);
    document.removeEventListener("visibilitychange", vis);
    document.removeEventListener("pause", goAway);
    document.removeEventListener("resume", comeBack);
    window.removeEventListener("pagehide", goAway);
    window.removeEventListener("pageshow", comeBack);
  };
}
