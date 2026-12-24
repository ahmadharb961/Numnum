import type { Metadata } from "next";
import { requireAdmin } from "@/server/auth";
import { prisma } from "@/server/db";
import { AdminNav } from "@/components/admin/nav";
import { I18nProvider } from "@/i18n/client";
import { FreshOnNavigate } from "@/components/fresh-on-navigate";
import { cookies } from "next/headers";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: { default: "Admin", template: "%s · numnum admin" }, robots: { index: false } };

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireAdmin();
  // The menu badges, all counted in one query (one database round trip on every admin page).
  const [c] = await prisma.$queryRaw<Record<"pendingRestaurants" | "verifications" | "creators" | "suspicious" | "pendingAdjustments" | "overdue" | "payments" | "disputes" | "reports" | "notifications" | "adRequests", number>[]>`
    SELECT
      (SELECT count(*) FROM restaurants WHERE status = 'PENDING_APPROVAL')::int AS "pendingRestaurants",
      (SELECT count(*) FROM restaurants WHERE "verificationStatus" = 'PENDING')::int AS verifications,
      (SELECT count(*) FROM creators WHERE status = 'PENDING' OR (status = 'APPROVED' AND verification = 'PENDING'))::int AS creators,
      (SELECT count(*) FROM orders WHERE suspicious)::int AS suspicious,
      (SELECT count(*) FROM commission_adjustments WHERE status = 'PENDING')::int AS "pendingAdjustments",
      (SELECT count(*) FROM invoices WHERE status = 'OVERDUE')::int AS overdue,
      (SELECT count(*) FROM payments WHERE status = 'SUBMITTED')::int AS payments,
      (SELECT count(*) FROM commission_disputes WHERE status IN ('OPEN', 'UNDER_REVIEW'))::int AS disputes,
      (SELECT count(*) FROM reports WHERE status = 'OPEN')::int AS reports,
      (SELECT count(*) FROM notifications WHERE audience = 'ADMIN' AND "readAt" IS NULL)::int AS notifications,
      (SELECT count(*) FROM ad_campaigns WHERE status = 'REQUESTED' OR (status = 'AWAITING_PAYMENT' AND "paymentSubmittedAt" IS NOT NULL))::int AS "adRequests"`;
  // Dark by default; "Light mode" in the menu switches the whole panel (remembered per device).
  const dark = (await cookies()).get("nn_admin_theme")?.value !== "light";
  return (
    // The admin panel stays in English, left to right, whatever language is chosen.
    <div className={cn("min-h-dvh", dark ? "bg-[#110e0c]" : "bg-canvas")} dir="ltr" lang="en">
      <I18nProvider locale="en" dict={null}>
      <AdminNav counts={c} dark={dark} />
      <FreshOnNavigate />
      <div className={cn("min-h-dvh lg:pl-60", dark ? "admin-dark" : "admin-light")}>{children}</div>
      </I18nProvider>
    </div>
  );
}
