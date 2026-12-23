"use server";

import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { requireAdmin, requireRestaurant } from "@/server/auth";
import { audit } from "@/server/audit";
import { AdError, adminCreateAd, approveAd, cancelAdRequest, rejectAd, requestAd, saveAdPrices, setAdState } from "@/server/ads";
import { readAdPrices } from "@/lib/ads";
import type { ActionResult } from "./menu";

function fail(e: unknown): ActionResult & { field?: string } {
  if (e instanceof AdError) return { ok: false, error: e.message, field: e.field };
  if (e instanceof ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the details", field: String(e.issues[0]?.path[0] ?? "") };
  return { ok: false, error: (e as Error).message || "Something went wrong" };
}

export async function requestAdAction(input: unknown): Promise<ActionResult & { field?: string }> {
  const ctx = await requireRestaurant("MANAGER");
  try {
    const ad = await requestAd(ctx.restaurant.id, ctx.user.id, input);
    await audit({ actorId: ctx.user.id, action: "ad.request", entityType: "ad_campaign", entityId: ad.id });
    revalidatePath("/dashboard/promote");
    return { ok: true, message: "Request sent. numnum will approve it shortly." };
  } catch (e) {
    return fail(e);
  }
}

export async function cancelAdRequestAction(id: string): Promise<ActionResult> {
  const ctx = await requireRestaurant("MANAGER");
  const ok = await cancelAdRequest(ctx.restaurant.id, id);
  revalidatePath("/dashboard/promote");
  return ok ? { ok: true, message: "Request canceled" } : { ok: false, error: "This request was already handled" };
}

export async function approveAdAction(id: string, priceCents: number | null): Promise<ActionResult> {
  const admin = await requireAdmin();
  try {
    await approveAd(admin.id, id, priceCents);
    revalidatePath("/admin/ads");
    return { ok: true, message: "Approved: the ad will run on its dates" };
  } catch (e) {
    return fail(e);
  }
}

export async function rejectAdAction(id: string, reason: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  try {
    await rejectAd(admin.id, id, reason);
    revalidatePath("/admin/ads");
    return { ok: true, message: "Rejected" };
  } catch (e) {
    return fail(e);
  }
}

export async function adStateAction(id: string, action: "PAUSE" | "RESUME" | "STOP"): Promise<ActionResult> {
  const admin = await requireAdmin();
  try {
    await setAdState(admin.id, id, action);
    revalidatePath("/admin/ads");
    return { ok: true, message: action === "PAUSE" ? "Paused" : action === "RESUME" ? "Running again" : "Stopped" };
  } catch (e) {
    return fail(e);
  }
}

export async function adminCreateAdAction(input: unknown): Promise<ActionResult & { field?: string }> {
  const admin = await requireAdmin();
  try {
    await adminCreateAd(admin.id, input);
    revalidatePath("/admin/ads");
    return { ok: true, message: "Ad booked" };
  } catch (e) {
    return fail(e);
  }
}

export async function saveAdPricesAction(perDayCents: Record<string, number>): Promise<ActionResult> {
  const admin = await requireAdmin();
  await saveAdPrices(admin.id, readAdPrices({ perDayCents }));
  revalidatePath("/admin/ads");
  revalidatePath("/dashboard/promote");
  return { ok: true, message: "Prices saved" };
}

export async function submitAdPaymentAction(id: string, ref: string): Promise<ActionResult> {
  const ctx = await requireRestaurant("MANAGER");
  try {
    const { submitAdPayment } = await import("@/server/ads");
    await submitAdPayment(ctx.restaurant.id, id, ref);
    revalidatePath("/dashboard/promote");
    return { ok: true, message: "Thanks! numnum will confirm your payment and start the ad." };
  } catch (e) {
    return fail(e);
  }
}

export async function confirmAdPaymentAction(id: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  try {
    const { confirmAdPayment } = await import("@/server/ads");
    await confirmAdPayment(admin.id, id);
    revalidatePath("/admin/ads");
    return { ok: true, message: "Payment confirmed: the ad runs on its dates" };
  } catch (e) {
    return fail(e);
  }
}
