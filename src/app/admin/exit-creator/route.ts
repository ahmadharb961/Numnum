import { seeOther } from "@/server/http";
import { cookies } from "next/headers";
import { ADMIN_AS_CREATOR_COOKIE } from "@/server/auth";

/** Leaves "Manage as admin" on a creator and goes back to Admin → Creators. */
export async function POST() {
  (await cookies()).delete(ADMIN_AS_CREATOR_COOKIE);
  return seeOther("/admin/creators?tab=approved");
}
