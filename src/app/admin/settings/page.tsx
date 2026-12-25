import { getSettings } from "@/server/settings";
import { imagesConfigured, photoCounts } from "@/server/cf-images";
import { DashPage } from "@/components/dashboard/page";
import { SettingsForm } from "@/components/admin/settings-form";
import { CloudflarePhotos } from "@/components/admin/cloudflare-photos";
import { AppHealth, EmailHealth } from "@/components/admin/app-health";
import Link from "@/components/link";
import { buttonClass } from "@/components/ui/button";

export const metadata = { title: "Settings" };

export default async function AdminSettingsPage() {
  const [s, photos] = await Promise.all([getSettings(), photoCounts()]);
  return (
    <DashPage title="Global settings" description="Changes are audit-logged. Commission changes apply only to future billable events.">
      <SettingsForm initial={s} />
      <CloudflarePhotos initial={photos} configured={imagesConfigured()} />
      <AppHealth />
      <EmailHealth />
      <div className="card p-4">
        <p className="font-semibold">Reel playback test</p>
        <p className="mt-1 text-sm text-ink-muted">Times reels on this phone: today&apos;s videos against the light MP4 files. Open it inside the numnum app.</p>
        <Link href="/test/reels" className={buttonClass("primary", "md", "mt-3")} data-testid="reel-test-link">Open the reel test</Link>
      </div>
    </DashPage>
  );
}
