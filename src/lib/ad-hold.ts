"use client";

import { useSyncExternalStore } from "react";

// While the opening ad is on screen, the feed's reel waits (no sound under the ad).
let held = false;
const subs = new Set<() => void>();

export function setAdHold(v: boolean) {
  held = v;
  subs.forEach((f) => f());
}

export function useAdHold() {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => held,
    () => false,
  );
}
