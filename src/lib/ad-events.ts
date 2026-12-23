/** Counts an ad's view, full watch or tap (never blocks or fails the screen). */
export function adEvent(id: string | null | undefined, kind: "view" | "complete" | "tap") {
  if (!id) return;
  void fetch("/api/ads/event", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, kind }), keepalive: true }).catch(() => {});
}
