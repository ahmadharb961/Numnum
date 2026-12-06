import type { Metadata } from "next";
import { BackButton } from "@/components/back-button";
import { VideoCompressTest } from "@/components/video-compress-test";

// Test page for phone-side reel compression: nothing is uploaded, nothing in the app uses it.
export const metadata: Metadata = { title: "Video compression test", robots: { index: false, follow: false } };

export default function VideoCompressTestPage() {
  return (
    <main className="container-app min-h-dvh bg-cream pb-16" style={{ paddingTop: "calc(1rem + var(--safe-top))" }}>
      {/* The app has no browser back button: back to Account (where admins open it from). */}
      <BackButton fallback="/account" className="mb-2 grid h-10 w-10 place-items-center rounded-full hover:bg-black/5" />
      <VideoCompressTest />
    </main>
  );
}
