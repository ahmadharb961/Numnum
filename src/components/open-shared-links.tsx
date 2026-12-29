"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { isAppLinkPath } from "@/lib/app-link-paths";

type AppPlugin = {
  addListener(e: "appUrlOpen", cb: (d: { url: string }) => void): Promise<{ remove(): void }> | { remove(): void };
  getLaunchUrl?(): Promise<{ url?: string } | undefined>;
};

/**
 * Inside the iPhone and Android apps: a shared numnum.me link (a reel, dish, restaurant…) tapped in
 * WhatsApp, Instagram or Messages opens the app; this then shows that page in it.
 */
export function OpenSharedLinks() {
  const router = useRouter();
  useEffect(() => {
    const app = (window as unknown as { Capacitor?: { Plugins?: { App?: AppPlugin } } }).Capacitor?.Plugins?.App;
    if (!app) return;
    const open = (raw?: string) => {
      if (!raw) return;
      let u: URL;
      try {
        u = new URL(raw);
      } catch {
        return;
      }
      if (!/^(www\.)?numnum\.me$/.test(u.hostname) || !isAppLinkPath(u.pathname)) return;
      const path = u.pathname + u.search + u.hash;
      if (path !== location.pathname + location.search + location.hash) router.push(path);
    };
    let off: { remove(): void } | undefined;
    let gone = false;
    void Promise.resolve(app.addListener("appUrlOpen", (d) => open(d.url))).then((h) => (gone ? h.remove() : (off = h)));
    // Opened from a link while the app wasn't running.
    void app.getLaunchUrl?.().then((d) => open(d?.url)).catch(() => {});
    return () => {
      gone = true;
      off?.remove();
    };
  }, [router]);
  return null;
}
