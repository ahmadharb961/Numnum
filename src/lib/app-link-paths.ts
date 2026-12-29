// The numnum.me pages that open in the iPhone and Android apps when someone taps a shared link
// (reels, dishes, restaurants, creators, group orders, offers). Every other link opens in the browser.
export const APP_LINK_PREFIXES = ["/reel/", "/item/", "/r/", "/c/", "/g/", "/offers"] as const;

export const isAppLinkPath = (path: string) => APP_LINK_PREFIXES.some((p) => path === p.replace(/\/$/, "") || path.startsWith(p));
