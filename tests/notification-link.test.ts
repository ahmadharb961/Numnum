import { describe, expect, it } from "vitest";
import { fromNotifications } from "@/lib/notification-link";

describe("opening a notification", () => {
  it("adds the way back to dashboard links", () => {
    expect(fromNotifications("/dashboard/reviews")).toBe("/dashboard/reviews?from=notifications");
    expect(fromNotifications("/dashboard/orders?ref=NN-12")).toBe("/dashboard/orders?ref=NN-12&from=notifications");
    expect(fromNotifications("/dashboard/billing/abc#pay")).toBe("/dashboard/billing/abc?from=notifications#pay");
  });
  it("leaves pages with their own back button alone", () => {
    expect(fromNotifications("/m/123")).toBe("/m/123");
  });
});
