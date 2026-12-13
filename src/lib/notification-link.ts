// Opening a notification adds ?from=notifications to dashboard links, so the page it opens shows a
// "← Notifications" link back to the list.

export const FROM_NOTIFICATIONS = "notifications";

export function fromNotifications(link: string): string {
  if (!link.startsWith("/dashboard")) return link; // other pages (a numnum message) have their own back button
  const [path, hash = ""] = link.split("#");
  return `${path}${path.includes("?") ? "&" : "?"}from=${FROM_NOTIFICATIONS}${hash ? `#${hash}` : ""}`;
}
