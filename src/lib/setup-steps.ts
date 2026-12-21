// The guided setup a new restaurant goes through, one screen per step (/dashboard/setup/<key>).
// Each step is done when the checklist items it covers are done (see onboardingChecklist).

export const SETUP_STEPS = [
  { key: "info", title: "Your restaurant", why: "Your logo, address and a few words about your food. Customers see them on your profile.", covers: ["info", "phone"] },
  { key: "delivery", title: "Delivery & pickup", why: "Pin your restaurant on the map and choose where you deliver and for how much.", covers: ["location", "fulfillment"] },
  { key: "menu", title: "Your menu", why: "Bring your whole menu in at once: from the QR menu on your tables, your website, photos of your printed menu, a PDF or a spreadsheet.", covers: ["menu"] },
  { key: "photos", title: "Dish photos", why: "Dishes with a photo get ordered more. You can also add them later.", covers: ["photos"] },
  { key: "reel", title: "Your first reel", why: "A short vertical video of one dish. Reels are how customers discover you on numnum.", covers: ["reels"] },
  { key: "live", title: "Go live", why: "Accept the commission agreement and publish your restaurant.", covers: ["agreement", "publish"] },
] as const;

/** Checklist items a restaurant must finish before it can publish (photos of every dish and a reel are recommended, not required). */
export const PUBLISH_REQUIRED: readonly string[] = ["info", "phone", "location", "fulfillment", "menu", "agreement"];

export type SetupStepKey = (typeof SETUP_STEPS)[number]["key"];

export const setupHref = (key: SetupStepKey) => `/dashboard/setup/${key}`;

/** The setup step that covers a checklist item. */
export function setupStepFor(checklistKey: string): SetupStepKey {
  return SETUP_STEPS.find((s) => (s.covers as readonly string[]).includes(checklistKey))?.key ?? "info";
}

/** Setup links a form may send people to after saving (anything else is ignored). */
export function isSetupHref(href: unknown): href is string {
  if (typeof href !== "string") return false;
  return href === "/dashboard" || SETUP_STEPS.some((s) => href === setupHref(s.key));
}
