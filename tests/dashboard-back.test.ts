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
