import type { Metadata } from "next";
import { VideoCompressTest } from "@/components/video-compress-test";

// Test page for phone-side reel compression: nothing is uploaded, nothing in the app uses it.
export const metadata: Metadata = { title: "Video compression test", robots: { index: false, follow: false } };

export default function VideoCompressTestPage() {
  return (
    <main className="container-app min-h-dvh bg-cream pb-16" style={{ paddingTop: "calc(1rem + var(--safe-top))" }}>
      <VideoCompressTest />
    </main>
  );
}
