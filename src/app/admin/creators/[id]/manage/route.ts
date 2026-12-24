import { seeOther } from "@/server/http";
import { cookies } from "next/headers";
import { ADMIN_AS_COOKIE, ADMIN_AS_CREATOR_COOKIE, getCurrentUser, hasRole } from "@/server/auth";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";

/** "Manage as admin": opens this creator's studio (profile, photo, banner, reels, insights) for an admin. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  const { id } = await params;
  if (!user || !hasRole(user, "ADMIN")) return seeOther("/login?next=/admin");
  const c = await prisma.creator.findUnique({ where: { id }, select: { id: true } });
  if (!c) return seeOther("/admin/creators");
  const jar = await cookies();
  jar.delete(ADMIN_AS_COOKIE);
  jar.set(ADMIN_AS_CREATOR_COOKIE, c.id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 8 });
  await audit({ actorId: user.id, action: "creator.admin_manage", entityType: "creator", entityId: c.id });
  return seeOther("/creator");
}
