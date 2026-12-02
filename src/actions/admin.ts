"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { RestaurantStatus, VerificationStatus } from "@prisma/client";
import { prisma } from "@/server/db";
import { requireAdmin } from "@/server/auth";
import { audit } from "@/server/audit";
import { ipHash } from "@/server/request";
import { notifyRestaurant, notifyUser } from "@/server/notifications";
import { getSettings, updateSettings, type Settings } from "@/server/settings";
import { adminCancelOrder } from "@/server/orders";
import { sendBroadcast, type BroadcastInput, type BroadcastResult } from "@/server/broadcast";
import { applyAdjustmentToInvoice, createAdjustment, decideAdjustment, generateInvoice, recordManualPayment, resolveDispute, reviewPayment, runBillingMaintenance, runMonthlyBilling, previewInvoice, refreshInvoiceStatus, type PaymentReview } from "@/server/billing";
import { recomputeItemRating, recomputeRestaurantRating } from "@/server/reviews";
import { sendVerifyEmail } from "@/server/restaurant-emails";
import { movePhotosToCloudflare, photoCounts } from "@/server/cf-images";
import { parseAmount } from "@/lib/money";
import { slugify } from "@/lib/slug";
import type { ActionResult } from "./menu";
import { AccountError, adminDeleteAccount, setAccountDisabled, updateAccount } from "@/server/admin-people";
import { changeCreatorHandle, checkHandle, CreatorError } from "@/server/creators";
import { resetLinkFor, sendPasswordReset } from "@/server/password-reset";
import { createCustomerByAdmin, createRestaurantByAdmin, setCommissionForRestaurants, type AdminCustomerInput, type AdminFormResult, type AdminRestaurantInput } from "@/server/admin-accounts";

async function admin() {
  const u = await requireAdmin();
  return { user: u, ip: await ipHash() };
}

function wrap<T>(fn: () => Promise<T>, msg?: string): Promise<ActionResult<T>> {
  return fn()
    .then((data) => ({ ok: true as const, data, message: msg }))
    .catch((e: Error) => ({ ok: false as const, error: e.message }));
}

// ───── Restaurants ─────

/**
 * Fixes a mistyped login email (e.g. a restaurant that signed up with a typo and never got the
 * confirmation). The new address must be confirmed again, so the confirmation email is sent to it.
 */
export async function changeLoginEmailAction(userId: string, newEmail: string) {
  const { user, ip } = await admin();
  return wrap(async () => {
    const email = newEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error("Enter a valid email");
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, emailVerifiedAt: true, staff: { select: { restaurantId: true } } } });
    if (!target) throw new Error("Account not found");
    if (target.email === email) throw new Error("That's already the login email");
    if (await prisma.user.findUnique({ where: { email } })) throw new Error("Another account already uses this email");
    const restaurant = target.staff.length > 0;
    // Restaurant owners confirm their email; customers never had to.
    await prisma.user.update({ where: { id: userId }, data: { email, ...(restaurant ? { emailVerifiedAt: null } : {}) } });
    if (restaurant) await sendVerifyEmail(userId).catch(() => false);
    for (const s of target.staff) await audit({ actorId: user.id, action: "user.email_change", entityType: "restaurant", entityId: s.restaurantId, data: { from: target.email, to: email }, ipHash: ip });
    revalidatePath("/admin/restaurants");
    return restaurant;
  }, `Login email changed to ${newEmail.trim().toLowerCase()}`);
}

export async function setRestaurantStatusAction(id: string, status: RestaurantStatus, reason?: string) {
  const { user, ip } = await admin();
  return wrap(async () => {
    const r = await prisma.restaurant.update({ where: { id }, data: { status, suspendedReason: status === "SUSPENDED" ? reason || "Suspended by administrator" : null, publishedAt: status === "ACTIVE" ? new Date() : undefined } });
    await audit({ actorId: user.id, action: `restaurant.status.${status.toLowerCase()}`, entityType: "restaurant", entityId: id, data: { reason }, ipHash: ip });
    const msg = { ACTIVE: "Your restaurant is live on numnum!", SUSPENDED: `Your restaurant was suspended${reason ? `: ${reason}` : ""}.`, PENDING_APPROVAL: "Your restaurant is pending review.", DRAFT: "Your restaurant was moved back to draft.", CLOSED: "Your restaurant was closed." }[status];
    await notifyRestaurant(r.id, { type: "ACCOUNT_STATUS", title: msg, link: "/dashboard" }, undefined, { email: true });
    revalidatePath(`/admin/restaurants/${id}`);
  }, "Status updated");
}

export async function updateRestaurantAdminAction(id: string, input: { commissionRate?: string; restrictReels?: boolean; restrictPromotion?: boolean; orderingEnabled?: boolean }) {
  const { user, ip } = await admin();
  return wrap(async () => {
    const data: { commissionRateBps?: number | null; restrictReels?: boolean; restrictPromotion?: boolean; orderingEnabled?: boolean } = {};
    if (input.commissionRate !== undefined) {
      if (input.commissionRate.trim() === "") data.commissionRateBps = null;
      else {
        const pct = Number(input.commissionRate);
        if (!Number.isFinite(pct) || pct < 0 || pct > 50) throw new Error("Commission rate must be between 0 and 50%");
        data.commissionRateBps = Math.round(pct * 100);
      }
    }
    if (input.restrictReels !== undefined) data.restrictReels = input.restrictReels;
    if (input.restrictPromotion !== undefined) data.restrictPromotion = input.restrictPromotion;
    if (input.orderingEnabled !== undefined) data.orderingEnabled = input.orderingEnabled;
    const before = await prisma.restaurant.findUniqueOrThrow({ where: { id }, select: { commissionRateBps: true, restrictReels: true, restrictPromotion: true, orderingEnabled: true } });
    await prisma.restaurant.update({ where: { id }, data });
    await audit({ actorId: user.id, action: "restaurant.admin_update", entityType: "restaurant", entityId: id, data: { before, after: data }, ipHash: ip });
    if (data.commissionRateBps !== undefined) await notifyRestaurant(id, { type: "COMMISSION_RATE", title: "Your commission rate was updated", body: "The new rate applies to future order requests only.", link: "/dashboard/billing" });
    revalidatePath(`/admin/restaurants/${id}`);
  }, "Saved");
}

// ───── Verification ─────

export async function decideVerificationAction(verificationId: string, status: Extract<VerificationStatus, "APPROVED" | "REJECTED" | "INFO_REQUIRED">, note: string) {
  const { user, ip } = await admin();
  return wrap(async () => {
    if (status !== "APPROVED" && !note.trim()) throw new Error("Add a note for the restaurant");
    const v = await prisma.restaurantVerification.update({ where: { id: verificationId }, data: { status, adminNote: note || null, reviewedById: user.id, reviewedAt: new Date() } });
    await prisma.restaurant.update({ where: { id: v.restaurantId }, data: { verificationStatus: status } });
    await audit({ actorId: user.id, action: `verification.${status.toLowerCase()}`, entityType: "restaurant", entityId: v.restaurantId, data: { note }, ipHash: ip });
    await notifyRestaurant(v.restaurantId, { type: "VERIFICATION_UPDATE", title: status === "APPROVED" ? "You're verified! ✓" : status === "REJECTED" ? "Verification request rejected" : "More information needed for verification", body: note || undefined, link: "/dashboard/verification" }, undefined, { email: true });
    revalidatePath("/admin/verifications");
  }, "Decision saved");
}

/** Admin verifies a restaurant directly (no request needed), after checking its business documents. */
export async function verifyRestaurantAction(restaurantId: string, note: string) {
  const { user, ip } = await admin();
  return wrap(async () => {
    if (!note.trim()) throw new Error("Say how you checked the business (e.g. commercial registration seen)");
    const now = new Date();
    const r = await prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { slug: true, verificationStatus: true } });
    if (r.verificationStatus === "APPROVED") return;
    await prisma.$transaction([
      prisma.restaurant.update({ where: { id: restaurantId }, data: { verificationStatus: "APPROVED" } }),
      // close any open request, and keep a record of this decision
      prisma.restaurantVerification.updateMany({ where: { restaurantId, status: { in: ["PENDING", "INFO_REQUIRED"] } }, data: { status: "APPROVED", adminNote: note, reviewedById: user.id, reviewedAt: now } }),
      prisma.restaurantVerification.create({ data: { restaurantId, status: "APPROVED", adminNote: note, reviewedById: user.id, reviewedAt: now } }),
    ]);
    await audit({ actorId: user.id, action: "verification.admin_verify", entityType: "restaurant", entityId: restaurantId, data: { note, before: r.verificationStatus }, ipHash: ip });
    await notifyRestaurant(restaurantId, { type: "VERIFICATION_UPDATE", title: "You're verified! ✓", body: "The verified badge now shows on your profile.", link: "/dashboard/verification" }, undefined, { email: true });
    revalidatePath(`/admin/restaurants/${restaurantId}`);
    revalidatePath("/admin/restaurants");
    revalidatePath("/admin/verifications");
    revalidatePath(`/r/${r.slug}`);
  }, "Restaurant verified");
}

export async function revokeVerificationAction(restaurantId: string, note: string) {
  const { user, ip } = await admin();
  return wrap(async () => {
    if (!note.trim()) throw new Error("Explain why the badge is revoked");
    await prisma.restaurant.update({ where: { id: restaurantId }, data: { verificationStatus: "REVOKED" } });
    await prisma.restaurantVerification.create({ data: { restaurantId, status: "REVOKED", adminNote: note, reviewedById: user.id, reviewedAt: new Date() } });
    await audit({ actorId: user.id, action: "verification.revoke", entityType: "restaurant", entityId: restaurantId, data: { note }, ipHash: ip });
    await notifyRestaurant(restaurantId, { type: "VERIFICATION_UPDATE", title: "Your verified badge was revoked", body: note, link: "/dashboard/verification" }, undefined, { email: true });
    revalidatePath(`/admin/restaurants/${restaurantId}`);
  }, "Badge revoked");
}

// ───── Orders ─────

export async function adminCancelOrderAction(orderId: string, note: string) {
  const { user, ip } = await admin();
  return wrap(async () => {
    if (!note.trim()) throw new Error("Add a note");
    await adminCancelOrder(user.id, orderId, note);
    await audit({ actorId: user.id, action: "order.cancel", entityType: "order", entityId: orderId, data: { note }, ipHash: ip });
    revalidatePath("/admin/orders");
  }, "Order updated");
}

export async function clearSuspiciousAction(orderId: string) {
  const { user, ip } = await admin();
  return wrap(async () => {
    await prisma.order.update({ where: { id: orderId }, data: { suspicious: false } });
    await audit({ actorId: user.id, action: "order.clear_suspicious", entityType: "order", entityId: orderId, ipHash: ip });
    revalidatePath("/admin/orders");
  }, "Flag cleared");
}

// ───── Commission, invoices, payments ─────

export async function previewInvoicesAction(period: string) {
  await admin();
  return wrap(async () => {
    const rids = new Set<string>();
    for (const r of await prisma.commissionEvent.findMany({ where: { status: "ACCRUED", invoiceId: null, period: { lte: period } }, select: { restaurantId: true }, distinct: ["restaurantId"] })) rids.add(r.restaurantId);
    for (const r of await prisma.commissionAdjustment.findMany({ where: { status: "APPROVED", invoiceId: null }, select: { restaurantId: true }, distinct: ["restaurantId"] })) rids.add(r.restaurantId);
    const names = await prisma.restaurant.findMany({ where: { id: { in: [...rids] } }, select: { id: true, displayName: true } });
    const rows = [];
    for (const id of rids) {
      const p = await previewInvoice(id, period);
      const existing = await prisma.invoice.findUnique({ where: { restaurantId_period: { restaurantId: id, period } }, select: { number: true } });
      rows.push({ restaurantId: id, name: names.find((n) => n.id === id)?.displayName ?? id, orders: p.events.length, subtotalCents: p.grossSubtotalCents, commissionCents: p.grossCommissionCents, adjustmentsCents: p.adjustmentsCents, totalCents: p.totalCents, existing: existing?.number ?? null });
    }
    return rows;
  });
}

export async function generateInvoicesAction(period: string, restaurantId?: string) {
  const { user, ip } = await admin();
  return wrap(async () => {
    const results = restaurantId ? [{ restaurantId, ...(await generateInvoice(restaurantId, period, user.id)) }].map((r) => ({ restaurantId: r.restaurantId, number: r.invoice?.number, created: r.created })) : await runMonthlyBilling(period, user.id);
    await audit({ actorId: user.id, action: "billing.generate_invoices", entityType: "billing", data: { period, restaurantId, created: results.filter((r) => r.created).length }, ipHash: ip });
    revalidatePath("/admin/commissions");
    revalidatePath("/admin/invoices");
    return results;
  });
}

export async function runMaintenanceAction() {
  const { user } = await admin();
  return wrap(async () => {
    const r = await runBillingMaintenance();
    await audit({ actorId: user.id, action: "billing.maintenance", entityType: "billing", data: r });
    revalidatePath("/admin/invoices");
    return r;
  });
}

export async function createAdjustmentAction(input: { restaurantId: string; amount: string; reason: string; commissionEventId?: string; approve: boolean; applyToInvoiceId?: string }) {
  const { user } = await admin();
  return wrap(async () => {
    const cents = parseAmount(input.amount, "USD");
    if (cents === null || cents === 0) throw new Error("Enter a non-zero amount (negative for a credit)");
    const adj = await createAdjustment(user.id, { restaurantId: input.restaurantId, amountCents: cents, reason: input.reason, commissionEventId: input.commissionEventId, approve: input.approve });
    if (input.approve && input.applyToInvoiceId) await applyAdjustmentToInvoice(user.id, adj.id, input.applyToInvoiceId);
    revalidatePath("/admin/commissions");
    revalidatePath(`/admin/restaurants/${input.restaurantId}`);
  }, "Adjustment recorded");
}

export async function decideAdjustmentAction(id: string, approve: boolean) {
  const { user } = await admin();
  return wrap(async () => {
    await decideAdjustment(user.id, id, approve);
    revalidatePath("/admin/commissions");
  }, approve ? "Approved" : "Rejected");
}

export async function applyAdjustmentAction(adjustmentId: string, invoiceId: string) {
  const { user } = await admin();
  return wrap(async () => {
    await applyAdjustmentToInvoice(user.id, adjustmentId, invoiceId);
    revalidatePath(`/admin/invoices/${invoiceId}`);
  }, "Applied to invoice");
}

export async function voidCommissionAction(eventId: string, reason: string) {
  const { user, ip } = await admin();
  return wrap(async () => {
    if (!reason.trim()) throw new Error("A reason is required");
    const ev = await prisma.commissionEvent.findUniqueOrThrow({ where: { id: eventId } });
    if (ev.status === "INVOICED") throw new Error("Invoiced entries can't be voided — create a credit adjustment instead");
    await prisma.commissionEvent.update({ where: { id: eventId }, data: { status: "VOIDED" } });
    await prisma.orderEvent.create({ data: { orderId: ev.orderId, type: "COMMISSION_VOIDED", actorType: "ADMIN", actorId: user.id, data: { reason } } });
    await audit({ actorId: user.id, action: "commission.void", entityType: "commission_event", entityId: eventId, data: { reason }, ipHash: ip });
    revalidatePath("/admin/commissions");
  }, "Entry voided");
}

export async function reviewPaymentAction(paymentId: string, action: "APPROVE" | "REJECT" | "MORE_INFO", amount: string, note: string) {
  const { user } = await admin();
  return wrap(async () => {
    let review: PaymentReview;
    if (action === "APPROVE") {
      const cents = parseAmount(amount, "USD");
      if (cents === null || cents <= 0) throw new Error("Enter the verified amount actually received");
      review = { action, verifiedAmountCents: cents, note };
    } else review = { action, note };
    await reviewPayment(user.id, paymentId, review);
    revalidatePath("/admin/payments");
  }, "Payment reviewed");
}

export async function recordManualPaymentAction(invoiceId: string, amount: string, reference: string, note: string) {
  const { user } = await admin();
  return wrap(async () => {
    const cents = parseAmount(amount, "USD");
    if (cents === null || cents <= 0) throw new Error("Enter a positive amount");
    if (!note.trim()) throw new Error("Describe how the payment was reconciled");
    await recordManualPayment(user.id, invoiceId, cents, reference, note);
    revalidatePath(`/admin/invoices/${invoiceId}`);
  }, "Payment recorded");
}

export async function refreshInvoiceAction(invoiceId: string) {
  await admin();
  return wrap(async () => {
    await prisma.$transaction((tx) => refreshInvoiceStatus(tx, invoiceId));
    revalidatePath(`/admin/invoices/${invoiceId}`);
  });
}

export async function resolveDisputeAction(id: string, accept: boolean, resolution: string) {
  const { user } = await admin();
  return wrap(async () => {
    await resolveDispute(user.id, id, accept, resolution);
    revalidatePath("/admin/disputes");
  }, "Dispute resolved");
}

export async function markDisputeReviewingAction(id: string) {
  const { user } = await admin();
  return wrap(async () => {
    await prisma.commissionDispute.update({ where: { id }, data: { status: "UNDER_REVIEW" } });
    await audit({ actorId: user.id, action: "dispute.review", entityType: "commission_dispute", entityId: id });
    revalidatePath("/admin/disputes");
  });
}

// ───── Moderation ─────

export async function moderateReelAction(id: string, action: "REMOVE" | "RESTORE" | "FEATURE" | "UNFEATURE" | "SPONSOR" | "UNSPONSOR", reason?: string) {
  const { user, ip } = await admin();
  return wrap(async () => {
    const reel = await prisma.reel.findUniqueOrThrow({ where: { id }, include: { restaurant: { select: { restrictPromotion: true } } } });
    const data =
      action === "REMOVE"
        ? { visibility: "REMOVED" as const, removedReason: reason || "Violates content guidelines" }
        : action === "RESTORE"
          ? // A creator can't re-publish: their accepted reel goes straight back live.
            { visibility: reel.creatorId && reel.tagStatus === "ACCEPTED" ? ("PUBLISHED" as const) : ("UNPUBLISHED" as const), removedReason: null }
          : action === "FEATURE" || action === "UNFEATURE"
            ? { featured: action === "FEATURE" }
            : { sponsored: action === "SPONSOR" };
    if ((action === "FEATURE" || action === "SPONSOR") && reel.restaurant.restrictPromotion) throw new Error("This restaurant's promoted content is restricted");
    await prisma.reel.update({ where: { id }, data });
    await audit({ actorId: user.id, action: `reel.${action.toLowerCase()}`, entityType: "reel", entityId: id, data: { reason }, ipHash: ip });
    if (action === "REMOVE" && reel.creatorId) {
      // A creator's reel: the creator hears about it (the restaurant only accepted the tag).
      const c = await prisma.creator.findUnique({ where: { id: reel.creatorId }, select: { userId: true } });
      if (c) await notifyUser(c.userId, { type: "CONTENT_REMOVED", title: "A reel was removed by moderation", body: reason, link: "/creator" });
    } else if (action === "REMOVE") await notifyRestaurant(reel.restaurantId, { type: "CONTENT_REMOVED", title: "A reel was removed by moderation", body: reason, link: `/dashboard/reels/${id}` });
    revalidatePath("/admin/moderation");
  }, "Done");
}

export async function moderateReviewAction(kind: "item" | "restaurant", id: string, status: "VISIBLE" | "HIDDEN" | "REMOVED", reason: string) {
  const { user, ip } = await admin();
  return wrap(async () => {
    if (kind === "item") {
      const r = await prisma.itemReview.update({ where: { id }, data: { status } });
      await recomputeItemRating(r.menuItemId);
    } else {
      const r = await prisma.restaurantReview.update({ where: { id }, data: { status } });
      await recomputeRestaurantRating(r.restaurantId);
    }
    await audit({ actorId: user.id, action: `review.${status.toLowerCase()}`, entityType: kind === "item" ? "item_review" : "restaurant_review", entityId: id, data: { reason }, ipHash: ip });
    revalidatePath("/admin/moderation");
  }, "Review updated");
}

export async function resolveReportAction(id: string, outcome: "ACTIONED" | "DISMISSED", resolution: string) {
  const { user } = await admin();
  return wrap(async () => {
    await prisma.report.update({ where: { id }, data: { status: outcome, resolution, resolvedById: user.id, resolvedAt: new Date() } });
    await audit({ actorId: user.id, action: `report.${outcome.toLowerCase()}`, entityType: "report", entityId: id, data: { resolution } });
    revalidatePath("/admin/moderation");
  }, "Report closed");
}

// ───── Categories ─────

export async function saveFoodCategoryAction(input: { id?: string; name: string; nameAr?: string; emoji?: string; imageUrl?: string; sortOrder?: number; active?: boolean }) {
  const { user } = await admin();
  return wrap(async () => {
    const name = input.name.trim();
    if (!name) throw new Error("Name is required");
    const imageUrl = input.imageUrl?.trim() || null;
    if (imageUrl && !/^\/(categories|media)\//.test(imageUrl) && !imageUrl.startsWith("https://imagedelivery.net/")) throw new Error("Upload the image here");
    const data = { name, nameAr: input.nameAr?.trim() || null, emoji: input.emoji?.trim() || null, imageUrl, sortOrder: input.sortOrder ?? 0, active: input.active ?? true };
    if (input.id) await prisma.foodCategory.update({ where: { id: input.id }, data });
    else await prisma.foodCategory.create({ data: { ...data, slug: slugify(name) } });
    await audit({ actorId: user.id, action: input.id ? "category.update" : "category.create", entityType: "food_category", entityId: input.id, data });
    revalidatePath("/admin/categories");
    revalidatePath("/restaurants");
  }, "Category saved");
}

export async function mergeFoodCategoryAction(fromId: string, intoId: string) {
  const { user } = await admin();
  return wrap(async () => {
    if (fromId === intoId) throw new Error("Choose a different category");
    const moved = await prisma.menuItem.updateMany({ where: { foodCategoryId: fromId }, data: { foodCategoryId: intoId } });
    await prisma.foodCategory.delete({ where: { id: fromId } });
    await audit({ actorId: user.id, action: "category.merge", entityType: "food_category", entityId: intoId, data: { fromId, moved: moved.count } });
    revalidatePath("/admin/categories");
  }, "Categories merged");
}

export async function deleteFoodCategoryAction(id: string) {
  const { user } = await admin();
  return wrap(async () => {
    await prisma.foodCategory.delete({ where: { id } });
    await audit({ actorId: user.id, action: "category.delete", entityType: "food_category", entityId: id });
    revalidatePath("/admin/categories");
  }, "Category removed");
}

// ───── Settings ─────

/** Moves one batch of photos to Cloudflare Images (the page calls it until none are left). */
export async function movePhotosAction() {
  const { user, ip } = await admin();
  return wrap(async () => {
    const r = await movePhotosToCloudflare(8); // small batches: each request stays well under hosting time limits
    if (r.moved) await audit({ actorId: user.id, action: "media.move_to_cloudflare", entityType: "media_asset", data: { moved: r.moved, remaining: r.remaining }, ipHash: ip });
    return { ...r, cloudflare: (await photoCounts()).cloudflare };
  });
}

export async function saveSettingsAction(patch: Partial<Settings>) {
  const { user, ip } = await admin();
  return wrap(async () => {
    const current = await getSettings();
    if (patch.defaultCommissionRateBps !== undefined && (patch.defaultCommissionRateBps < 0 || patch.defaultCommissionRateBps > 5000)) throw new Error("Commission must be between 0% and 50%");
    if (patch.autoCompleteHours !== undefined && (patch.autoCompleteHours < 1 || patch.autoCompleteHours > 72)) throw new Error("Auto-complete must be between 1 and 72 hours");
    if (patch.lbpPerUsd !== undefined && !(patch.lbpPerUsd > 0)) throw new Error("Exchange rate must be positive");
    if (patch.invoiceDueDays !== undefined && (patch.invoiceDueDays < 1 || patch.invoiceDueDays > 90)) throw new Error("Due days must be 1–90");
    if (patch.appLinks) {
      const ok = (v: string, host: RegExp) => !v || (/^https:\/\//.test(v) && host.test(new URL(v).hostname));
      if (!ok(patch.appLinks.ios.trim(), /(^|\.)apple\.com$/)) throw new Error("The App Store link must be an https://apps.apple.com/… address");
      if (!ok(patch.appLinks.android.trim(), /^play\.google\.com$/)) throw new Error("The Google Play link must be an https://play.google.com/… address");
      patch = { ...patch, appLinks: { ios: patch.appLinks.ios.trim(), android: patch.appLinks.android.trim() } };
    }
    // One round trip for the whole section, the audit entry alongside it.
    await Promise.all([
      updateSettings(patch, user.id),
      audit({ actorId: user.id, action: "settings.update", entityType: "platform_settings", data: { keys: Object.keys(patch), before: Object.fromEntries(Object.keys(patch).map((k) => [k, current[k as keyof Settings]])), after: patch }, ipHash: ip }),
    ]);
    revalidatePath("/admin/settings");
  }, "Settings saved");
}

export async function markAdminNotificationsReadAction() {
  await admin();
  return wrap(async () => {
    await prisma.notification.updateMany({ where: { audience: "ADMIN", readAt: null }, data: { readAt: new Date() } });
    revalidatePath("/admin", "layout");
  });
}

export async function sendBroadcastAction(input: BroadcastInput): Promise<BroadcastResult> {
  const admin = await requireAdmin();
  const r = await sendBroadcast(input, admin.id);
  if (r.ok) revalidatePath("/admin/push");
  return r;
}

// ───── Accounts created by an admin ─────

export async function createRestaurantAdminAction(input: AdminRestaurantInput): Promise<AdminFormResult> {
  const { user } = await admin();
  const r = await createRestaurantByAdmin(user.id, input);
  if (r.ok) revalidatePath("/admin/restaurants");
  return r;
}

export async function createCustomerAdminAction(input: AdminCustomerInput): Promise<AdminFormResult> {
  const { user } = await admin();
  const r = await createCustomerByAdmin(user.id, input);
  if (r.ok) revalidatePath("/admin/customers");
  return r;
}

/** One commission rate for the selected restaurants; empty = back to the platform default. */
export async function bulkCommissionAction(ids: string[], rate: string | null) {
  const { user } = await admin();
  return wrap(async () => {
    const { changed } = await setCommissionForRestaurants(user.id, ids, rate);
    for (const id of changed) await notifyRestaurant(id, { type: "COMMISSION_RATE", title: "Your commission rate was updated", body: "The new rate applies to future order requests only.", link: "/dashboard/billing" });
    revalidatePath("/admin/restaurants");
    return { changed: changed.length };
  }, "Commission updated");
}

// ───── Accounts (Admin → Customers) ─────

type AccountResult = { ok: true; message: string } | { ok: false; error: string; field?: string };
const accountFail = (e: unknown): AccountResult => ({ ok: false, error: e instanceof Error ? e.message : "Something went wrong", field: e instanceof AccountError ? e.field : undefined });
const refreshAccount = (id: string) => {
  revalidatePath("/admin/customers");
  revalidatePath(`/admin/customers/${id}`);
};

export async function updateAccountAction(id: string, input: { name: string; phone: string }): Promise<AccountResult> {
  const { user } = await admin();
  try {
    await updateAccount(user.id, id, input);
    refreshAccount(id);
    return { ok: true, message: "Saved" };
  } catch (e) {
    return accountFail(e);
  }
}

export async function setAccountDisabledAction(id: string, disabled: boolean): Promise<AccountResult> {
  const { user } = await admin();
  try {
    await setAccountDisabled(user.id, id, disabled);
    refreshAccount(id);
    return { ok: true, message: disabled ? "Account disabled: they can't log in" : "Account enabled" };
  } catch (e) {
    return accountFail(e);
  }
}

export async function deleteAccountAdminAction(id: string): Promise<AccountResult> {
  const { user } = await admin();
  try {
    await adminDeleteAccount(user.id, id);
  } catch (e) {
    return accountFail(e);
  }
  revalidatePath("/admin/customers");
  // Back to the list, done by the server together with the action (a client-side push after it can
  // be dropped while the deleted person's page refreshes).
  redirect("/admin/customers");
}

export async function sendPasswordResetAdminAction(id: string): Promise<AccountResult> {
  const { user } = await admin();
  const u = await prisma.user.findUnique({ where: { id }, select: { email: true } });
  if (!u) return { ok: false, error: "Account not found" };
  const r = await sendPasswordReset(u.email);
  await audit({ actorId: user.id, action: "user.password_reset_sent", entityType: "user", entityId: id, data: { result: r } });
  if (r === "sent") return { ok: true, message: `Password reset link sent to ${u.email}` };
  if (r === "no-account") return { ok: false, error: "This account is disabled: enable it first" };
  return { ok: false, error: "The email couldn't be sent (see Settings → App health). Use “Copy reset link” and send it by WhatsApp." };
}

/** Admin: a reset link to send the person directly (WhatsApp), when the email doesn't reach them. */
export async function copyResetLinkAdminAction(id: string): Promise<{ ok: true; link: string } | { ok: false; error: string }> {
  const { user } = await admin();
  const link = await resetLinkFor(id);
  if (!link) return { ok: false, error: "Account not found" };
  await audit({ actorId: user.id, action: "user.password_reset_link", entityType: "user", entityId: id });
  return { ok: true, link };
}

/** Admin: a test email to the admin's own address (checks the mail settings end to end). */
export async function sendTestEmailAction(): Promise<{ ok: boolean; message: string }> {
  const { user } = await admin();
  const { sendEmail } = await import("@/server/email");
  const ok = await sendEmail(user.email, "numnum test email", "This is a test from Admin → Settings → App health. If you got it, emails (password resets, receipts) are working.");
  return ok ? { ok: true, message: `Test email sent to ${user.email}. Check the inbox and the spam folder.` } : { ok: false, message: "The test email failed. The reason is listed below." };
}

/** Admin: is this username free for that creator? (live, as the admin types) */
export async function adminCheckHandleAction(creatorId: string, handle: string) {
  await admin();
  const c = await prisma.creator.findUnique({ where: { id: creatorId }, select: { userId: true } });
  if (!c) return { handle, available: false, error: "Creator not found" };
  return checkHandle(c.userId, String(handle ?? "").slice(0, 40));
}

/** Admin: change a creator's username any time (doesn't use up the creator's own 3-month change). */
export async function adminChangeCreatorHandleAction(creatorId: string, handle: string): Promise<AccountResult> {
  const { user } = await admin();
  try {
    const before = await prisma.creator.findUnique({ where: { id: creatorId }, select: { handle: true, userId: true } });
    const c = await changeCreatorHandle(creatorId, handle, { byAdminId: user.id });
    if (before) {
      revalidatePath(`/c/${before.handle}`);
      refreshAccount(before.userId);
    }
    revalidatePath(`/c/${c.handle}`);
    revalidatePath("/admin/creators");
    return { ok: true, message: `Username changed to @${c.handle}` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Something went wrong", field: e instanceof CreatorError ? e.field : undefined };
  }
}
