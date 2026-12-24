import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { Restaurant, Role, StaffRole } from "@prisma/client";
import { prisma } from "./db";
import { hmac, randomToken } from "./crypto";
import { ipHash } from "./request";
import { isLocale, LOCALE_COOKIE } from "@/i18n/core";

export const SESSION_COOKIE = "nn_session";
export const RESTAURANT_COOKIE = "nn_rest";
const SESSION_DAYS = 30;

export { hashPassword, verifyPassword, validatePassword } from "./passwords";

export async function createSession(userId: string, userAgent?: string | null) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await prisma.session.create({
    data: { tokenHash: hmac(token), userId, expiresAt, ipHash: await ipHash(), userAgent: userAgent?.slice(0, 200) },
  });
  const jar = await cookies();
  // Language follows the account: a saved choice applies on this device; otherwise this device's choice is saved.
  const device = jar.get(LOCALE_COOKIE)?.value;
  const u = await prisma.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() }, select: { locale: true } });
  if (isLocale(u.locale)) jar.set(LOCALE_COOKIE, u.locale, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  else if (isLocale(device)) await prisma.user.update({ where: { id: userId }, data: { locale: device } });
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await prisma.session.deleteMany({ where: { tokenHash: hmac(token) } });
  jar.delete(SESSION_COOKIE);
  jar.delete(RESTAURANT_COOKIE);
}

export type CurrentUser = {
  id: string;
  email: string;
  name: string;
  phone: string | null;
  roles: Role[];
};

// React's cache() only works while rendering a page; API routes call getCurrentUser() from several
// helpers too, so the answer is also kept per request (keyed on that request's cookie store).
const perRequest = new WeakMap<object, { token: string; user: Promise<CurrentUser | null> }>();

export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const known = perRequest.get(jar);
  if (known?.token === token) return known.user; // (a new sign-in in the same request has a new token)
  const user = userForSessionToken(token);
  perRequest.set(jar, { token, user });
  return user;
});

/** The signed-in user for a session cookie: one query (session + user + roles), as it runs on every signed-in page. */
export async function userForSessionToken(token: string): Promise<CurrentUser | null> {
  const [u] = await prisma.$queryRaw<{ id: string; email: string; name: string; phone: string | null; roles: Role[] }[]>`
    SELECT u.id, u.email, u.name, u.phone,
      COALESCE((SELECT array_agg(r.role::text) FROM user_roles r WHERE r."userId" = u.id), '{}') AS roles
    FROM sessions s JOIN users u ON u.id = s."userId"
    WHERE s."tokenHash" = ${hmac(token)} AND s."expiresAt" > now() AND u.disabled = false`;
  return u ? { id: u.id, email: u.email, name: u.name, phone: u.phone, roles: u.roles } : null;
}

export function hasRole(user: CurrentUser | null, role: Role) {
  return !!user?.roles.includes(role);
}

export async function requireUser(next = "/login"): Promise<CurrentUser> {
  const u = await getCurrentUser();
  if (!u) redirect(`/login?next=${encodeURIComponent(next)}`);
  return u;
}

/** Set by "Manage as admin" on a creator: the creator an admin is currently working as. */
export const ADMIN_AS_CREATOR_COOKIE = "nn_admin_creator";

export type CreatorActor = CurrentUser & { asAdmin?: { adminId: string; creatorId: string; handle: string; name: string } };

/**
 * Who the creator studio works for: the logged-in creator, or (an admin who tapped "Manage as
 * admin") that creator, so the admin can edit their profile, reels and see their insights.
 */
export const getCreatorActor = cache(async (): Promise<CreatorActor | null> => {
  const u = await getCurrentUser();
  if (!u) return null;
  const id = (await cookies()).get(ADMIN_AS_CREATOR_COOKIE)?.value;
  if (id && hasRole(u, "ADMIN")) {
    const c = await prisma.creator.findUnique({ where: { id }, select: { id: true, userId: true, handle: true, displayName: true } });
    if (c) return { ...u, id: c.userId, asAdmin: { adminId: u.id, creatorId: c.id, handle: c.handle, name: c.displayName } };
  }
  return u;
});

export async function requireCreatorUser(next = "/creator"): Promise<CreatorActor> {
  const u = await getCreatorActor();
  if (!u) redirect(`/login?next=${encodeURIComponent(next)}`);
  return u;
}

export async function requireAdmin(): Promise<CurrentUser> {
  const u = await getCurrentUser();
  if (!u) redirect("/login?next=/admin");
  if (!hasRole(u, "ADMIN")) redirect("/");
  return u;
}

const STAFF_RANK: Record<StaffRole, number> = { STAFF: 1, MANAGER: 2, OWNER: 3 };

export type RestaurantContext = {
  user: CurrentUser;
  restaurant: Restaurant;
  staffRole: StaffRole;
  memberships: { id: string; displayName: string }[];
  /** A platform admin managing this restaurant from the admin panel ("Manage as admin"). */
  asAdmin?: boolean;
};

/** Set by "Manage as admin": the restaurant an admin is currently working in. */
export const ADMIN_AS_COOKIE = "nn_admin_as";

/** Resolves the active restaurant for the current staff user. Enforces tenant isolation. */
export const getRestaurantContext = cache(async (): Promise<RestaurantContext | null> => {
  const user = await getCurrentUser();
  if (!user) return null;
  const jar0 = await cookies();
  const asId = jar0.get(ADMIN_AS_COOKIE)?.value;
  if (asId && hasRole(user, "ADMIN")) {
    const r = await prisma.restaurant.findUnique({ where: { id: asId } });
    if (r) return { user, restaurant: r, staffRole: "OWNER", memberships: [{ id: r.id, displayName: r.displayName }], asAdmin: true };
  }
  const memberships = await prisma.restaurantStaff.findMany({
    where: { userId: user.id },
    // The restaurant comes in the same query, so a restaurant deleted a moment ago can't crash the page.
    include: { restaurant: true },
    orderBy: { createdAt: "asc" },
  });
  if (!memberships.length) return null;
  const jar = await cookies();
  const chosen = jar.get(RESTAURANT_COOKIE)?.value;
  const m = memberships.find((x) => x.restaurantId === chosen) ?? memberships[0];
  return {
    user,
    restaurant: m.restaurant,
    staffRole: m.role,
    memberships: memberships.map((x) => ({ id: x.restaurant.id, displayName: x.restaurant.displayName })),
  };
});

export async function requireRestaurant(minRole: StaffRole = "STAFF"): Promise<RestaurantContext> {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/dashboard");
  const ctx = await getRestaurantContext();
  if (!ctx) redirect("/business/register");
  if (STAFF_RANK[ctx.staffRole] < STAFF_RANK[minRole]) throw new PermissionError(`Requires ${minRole.toLowerCase()} access`);
  return ctx;
}

export function canAccess(role: StaffRole, minRole: StaffRole) {
  return STAFF_RANK[role] >= STAFF_RANK[minRole];
}

export class PermissionError extends Error {
  status = 403;
}

export class UserError extends Error {
  status = 400;
}
