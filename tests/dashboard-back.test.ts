import { describe, expect, it } from "vitest";
import { parentPath } from "@/components/dashboard/back";

describe("dashboard Back fallback", () => {
  it("goes up one level", () => {
    expect(parentPath("/dashboard/billing")).toBe("/dashboard");
    expect(parentPath("/dashboard/billing/inv_1")).toBe("/dashboard/billing");
    expect(parentPath("/dashboard/reels/abc")).toBe("/dashboard/reels");
    expect(parentPath("/dashboard/reels/new")).toBe("/dashboard/reels");
  });
  it("sends menu sub-screens to the menu", () => {
    expect(parentPath("/dashboard/menu/items/123")).toBe("/dashboard/menu");
    expect(parentPath("/dashboard/menu/import")).toBe("/dashboard/menu");
  });
});

describe("insights date range", async () => {
  const { parseRange } = await import("@/server/insights");
  it("accepts dates picked the wrong way round", () => {
    const r = parseRange({ from: "2026-12-10", to: "2026-12-01" });
    expect(r.from.toISOString().slice(0, 10)).toBe("2026-12-01");
    expect(r.to.toISOString().slice(0, 10)).toBe("2026-12-11");
  });
  it("shows the last 30 days by default", () => {
    const r = parseRange({});
    expect(Math.round((r.to.getTime() - r.from.getTime()) / 86400_000)).toBe(30);
  });
});
