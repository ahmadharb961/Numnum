import { redirect } from "next/navigation";
import { requireRestaurant } from "@/server/auth";
import { onboardingChecklist } from "@/server/restaurants";
import { SETUP_STEPS, setupHref } from "@/lib/setup-steps";

/** Opens the first setup step that isn't done yet. */
export default async function SetupStartPage() {
  const ctx = await requireRestaurant("MANAGER");
  const checklist = await onboardingChecklist(ctx.restaurant.id);
  const done = new Set(checklist.filter((c) => c.done).map((c) => c.key));
  const next = SETUP_STEPS.find((s) => !s.covers.every((k) => done.has(k)));
  redirect(next ? setupHref(next.key) : "/dashboard");
}
