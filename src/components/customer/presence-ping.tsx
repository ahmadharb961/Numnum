"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

const platform = () => {
  const ua = navigator.userAgent;
  if (!/NumnumApp\//.test(ua)) return "web";
  return /iPhone|iPad|iPod|Macintosh/.test(ua) ? "ios" : "android";
};

/** Tells numnum this page is open (every 30 s while visible), so the owner sees live visitors. */
export function PresencePing() {
  const path = usePathname();
  useEffect(() => {
    const send = () => {
      if (document.visibilityState !== "visible") return;
      const body = JSON.stringify({ path, platform: platform() });
      void fetch("/api/presence", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
    };
    send();
    const t = setInterval(send, 30_000);
    document.addEventListener("visibilitychange", send);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", send);
    };
  }, [path]);
  return null;
}
