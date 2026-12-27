// Leaving numnum for another app and coming back.
//
// In a browser the page fires "visibilitychange". Inside the iPhone and Android apps (Capacitor) it
// often doesn't: the app sends "pause" and "resume" on the document instead (Dec 27: reels stayed
// frozen in the app after coming back because only "visibilitychange" was listened to). Listen to
// all of them; "back" fires at most once per return.
export function onAppLeaveReturn(leave: () => void, back: () => void): () => void {
  let away = false;
  const goAway = () => {
    if (away) return;
    away = true;
    leave();
  };
  const comeBack = () => {
    if (!away || document.visibilityState === "hidden") return;
    away = false;
    back();
  };
  const vis = () => (document.visibilityState === "hidden" ? goAway() : comeBack());
  document.addEventListener("visibilitychange", vis);
  document.addEventListener("pause", goAway);
  document.addEventListener("resume", comeBack);
  window.addEventListener("pagehide", goAway);
  window.addEventListener("pageshow", comeBack);
  return () => {
    document.removeEventListener("visibilitychange", vis);
    document.removeEventListener("pause", goAway);
    document.removeEventListener("resume", comeBack);
    window.removeEventListener("pagehide", goAway);
    window.removeEventListener("pageshow", comeBack);
  };
}
