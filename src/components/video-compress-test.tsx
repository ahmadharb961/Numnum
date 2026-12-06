"use client";

import { useEffect, useState } from "react";
import { compressForUpload, VIDEO_BPS, type CompressResult } from "@/lib/compress-upload";

const TARGETS = [1_500_000, 2_000_000, 3_000_000];

type Info = { width: number; height: number; seconds: number; mbps: number; mb: number; sound: boolean; format: string };

/** Picture size, length, bitrate and sound of a video file, read on the phone. */
async function describe(file: File): Promise<Info | null> {
  try {
    const mb = await import("mediabunny");
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    const video = await input.getPrimaryVideoTrack();
    const seconds = await input.computeDuration();
    return {
      width: video?.displayWidth ?? 0,
      height: video?.displayHeight ?? 0,
      seconds,
      mbps: seconds ? (file.size * 8) / seconds / 1e6 : 0,
      mb: file.size / 1e6,
      sound: !!(await input.getPrimaryAudioTrack()),
      // e.g. "hevc hvc1.2.4.L150.B0, HDR, aac": what the phone recorded, for when compressing fails.
      format: [video?.codec ?? "unknown", await video?.getCodecParameterString().catch(() => null), (await video?.hasHighDynamicRange().catch(() => false)) ? "HDR" : null, (await input.getPrimaryAudioTrack())?.codec]
        .filter(Boolean)
        .join(", "),
    };
  } catch {
    return null;
  }
}

const show = (i: Info | null) => (i ? `${Math.min(i.width, i.height)}p (${i.width}×${i.height}) · ${i.mb.toFixed(1)} MB · ${i.mbps.toFixed(2)} Mbps · ${i.seconds.toFixed(1)} s · ${i.sound ? "with sound" : "NO sound"} · ${i.format}` : "couldn't be read");

/**
 * Pick a video: the phone compresses it exactly as the upload screens would, and shows the result
 * next to the original, with the compressed video to watch. Nothing leaves the phone.
 */
export function VideoCompressTest() {
  const [busy, setBusy] = useState<number | null>(null);
  const [before, setBefore] = useState<Info | null>(null);
  const [after, setAfter] = useState<Info | null>(null);
  const [result, setResult] = useState<CompressResult | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [device, setDevice] = useState("");
  const [target, setTarget] = useState(VIDEO_BPS);
  const [high, setHigh] = useState(false);

  useEffect(() => {
    setDevice(`${navigator.userAgent} · video encoder: ${typeof VideoEncoder !== "undefined" ? "yes" : "no"}`);
  }, []);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);

  async function pick(file: File | undefined) {
    if (!file) return;
    setResult(null);
    setAfter(null);
    setUrl(null);
    setBusy(0);
    setBefore(await describe(file));
    const r = await compressForUpload(file, setBusy, { videoBps: target, high });
    setResult(r);
    setAfter(r.compressed ? await describe(r.file) : null);
    setUrl(URL.createObjectURL(r.file));
    setBusy(null);
  }

  return (
    <div className="card space-y-4 p-5">
      <h1 className="text-lg font-bold">Video compression test</h1>
      <p className="text-sm text-ink-muted">Pick a reel video from this phone. The phone makes it light (720p) the way the upload screens would. Nothing is uploaded. Try each level with the same video and compare the picture.</p>
      <div className="flex gap-2" role="radiogroup" aria-label="Target">
        {TARGETS.map((t) => (
          <button key={t} type="button" role="radio" aria-checked={t === target} disabled={busy != null} onClick={() => setTarget(t)} className={`h-10 flex-1 rounded-xl border text-sm font-bold ${t === target ? "border-brand-500 bg-brand-50 text-brand-700" : "border-ink-muted/30 text-ink-muted"}`}>
            {(t / 1e6).toFixed(1)} Mbps
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={high} disabled={busy != null} onChange={(e) => setHigh(e.target.checked)} className="h-5 w-5 accent-brand-500" />
        H.264 High (sharper; if it freezes on this phone it&apos;s redone in standard)
      </label>
      <label className="flex h-12 w-full cursor-pointer items-center justify-center rounded-2xl bg-brand-500 text-sm font-bold text-white">
        {busy == null ? "Choose a video" : `Compressing… ${busy}%`}
        <input type="file" accept="video/*" className="hidden" disabled={busy != null} onChange={(e) => void pick(e.target.files?.[0])} data-testid="test-video-input" />
      </label>
      {before && (
        <dl className="space-y-2 text-sm" data-testid="test-video-result">
          <div>
            <dt className="font-semibold">Original</dt>
            <dd>{show(before)}</dd>
          </div>
          {result && (
            <div>
              <dt className="font-semibold">
                Result (target {(target / 1e6).toFixed(1)} Mbps{high ? ", High asked" : ""})
              </dt>
              <dd>{result.compressed ? show(after) : `Kept the original (${result.reason})`}</dd>
              <dd className="text-ink-muted">Took {(result.ms / 1000).toFixed(1)} s on this phone</dd>
            </div>
          )}
        </dl>
      )}
      {url && <video src={url} controls playsInline className="w-full rounded-xl bg-black" style={{ maxHeight: "60vh" }} />}
      <p className="break-words text-xs text-ink-soft">{device}</p>
    </div>
  );
}
