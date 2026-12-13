/**
 * Marking a notification read happens in the background while its page opens. The opened page
 * waits for it, then refreshes once, so the bell count and the list are up to date without slowing
 * the tap down.
 */
let pending: Promise<unknown> | null = null;

export function markNotificationRead(id: string) {
  pending = fetch(`/api/dashboard/notifications/${encodeURIComponent(id)}/read`, { method: "POST", keepalive: true }).catch(() => {});
  return pending;
}

/** The mark-read still in flight from the last tap, if any (handed out once). */
export function takePendingNotificationRead() {
  const p = pending;
  pending = null;
  return p;
}
