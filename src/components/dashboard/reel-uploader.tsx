"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Film, CheckCircle2 } from "lucide-react";
import { CoverPicker, type Cover } from "@/components/cover-picker";
import { createReelAction, startStreamUploadAction } from "@/actions/reels";
import { uploadFile } from "./upload";
import { compressForUpload } from "@/lib/compress-upload";
import { makeHlsPackage, sendHlsPackage } from "@/lib/hls-package";
import { ItemPicker } from "./item-picker";
import { Button } from "@/components/ui/button";
import { Alert, Field } from "@/components/ui/misc";
import { useT } from "@/i18n/client";

export function ReelUploader({ items, defaultItemId, canPublish, stream, afterSave }: { items: { id: string; label: string; sku: string }[]; defaultItemId?: string; canPublish: boolean; stream: boolean; /** Where to go once saved (default: the new reel's page). */ afterSave?: string }) {
  const t = useT();
  const router = useRouter();
  const [video, setVideo] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [assetId, setAssetId] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [preparing, setPreparing] = useState<number | null>(null);
  const [itemId, setItemId] = useState(defaultItemId ?? "");
  const [caption, setCaption] = useState("");
  const [poster, setPoster] = useState<Cover | null>(null);
  const [publish, setPublish] = useState(canPublish);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const vInput = useRef<HTMLInputElement>(null);

  async function pickVideo(original: File) {
    setError(null);
    const max = stream ? 500 : 200;
    if (original.size > max * 1024 * 1024) return setError(t("Video is larger than {n} MB", { n: max }));
    setVideo(original);
    setPreview(URL.createObjectURL(original));
    setPoster(null); // a new video: its cover is picked again
    setAssetId(null);
    setProgress(0);
    try {
      // Made light on this phone first (720p, H.264 High, ~2 Mbps, 1 s keyframes); the original if that can't be done here.
      setPreparing(0);
      const prepared = await compressForUpload(original, setPreparing);
      const f = prepared.file;
      setPreparing(null);
      if (stream) {
        // Resumable upload straight from the phone to Cloudflare Stream.
        const start = await startStreamUploadAction(f.name, f.size);
        if (!start.ok) throw new Error(start.error);
        // Automatic quality (720p/480p/360p in 2-second pieces), made on this phone from the light
        // file while it uploads, then sent straight to R2 in the background: the uploader never waits
        // for it, and the reel switches to it as soon as it's there (see lib/hls-package.ts).
        if (prepared.compressed) void makeHlsPackage(f).then((pkg) => pkg && sendHlsPackage(pkg, start.data!));
        const tus = await import("tus-js-client");
        await new Promise<void>((resolve, reject) => {
          const up = new tus.Upload(f, {
            endpoint: `/api/reels/tus?assetId=${encodeURIComponent(start.data!)}`,
            chunkSize: 50 * 1024 * 1024,
            retryDelays: [0, 2000, 5000, 10000, 20000],
            metadata: { filename: f.name, filetype: f.type },
            onProgress: (sent, total) => setProgress(Math.round((sent / total) * 100)),
            onSuccess: () => resolve(),
            onError: (err) => reject(new Error("Upload failed. Check your connection and try again." + (err?.message ? ` (${err.message.slice(0, 80)})` : ""))),
          });
          up.start();
        });
        setAssetId(start.data!);
      } else {
        const res = await uploadFile(f, "video", { onProgress: setProgress, retries: 3 });
        setAssetId(res.id);
      }
    } catch (e) {
      setError((e as Error).message);
      setProgress(null);
      setPreparing(null);
    }
  }

  async function save() {
    if (!assetId) return setError("Wait for the video upload to finish");
    if (!itemId) return setError("Choose the menu item shown in this reel");
    setSaving(true);
    const res = await createReelAction({ videoAssetId: assetId, menuItemId: itemId, caption, posterAssetId: poster?.id, publish });
    setSaving(false);
    if (!res.ok) return setError(res.error);
    router.push(afterSave ?? `/dashboard/reels/${res.data}`);
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
      <div>
        {preview ? (
          <div className="relative mx-auto aspect-[9/16] w-full max-w-[320px] overflow-hidden rounded-2xl bg-black">
            <video src={preview} className="h-full w-full object-cover" muted playsInline loop autoPlay controls={false} />
            {progress !== null && !assetId && (
              <div className="absolute inset-x-3 bottom-3 rounded-xl bg-black/70 p-3 text-xs font-semibold text-white" data-testid="upload-stage">
                {preparing !== null ? t("Preparing video… {n}%", { n: preparing }) : t("Uploading… {n}%", { n: progress })}
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/20">
                  <div className="h-full bg-brand-500 transition-all" style={{ width: `${preparing ?? progress}%` }} />
                </div>
              </div>
            )}
            {assetId && (
              <div className="absolute start-3 top-3 inline-flex items-center gap-1 rounded-full bg-emerald-500 px-2.5 py-1 text-xs font-bold text-white">
                <CheckCircle2 className="h-3.5 w-3.5" /> {t("Uploaded")}
              </div>
            )}
          </div>
        ) : (
          <button onClick={() => vInput.current?.click()} className="mx-auto flex aspect-[9/16] w-full max-w-[320px] flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-black/15 bg-white text-center">
            <Film className="h-10 w-10 text-brand-500" />
            <span className="font-bold">{t("Choose or record a video")}</span>
            <span className="px-6 text-xs text-ink-muted">{t("MP4, MOV or WebM · vertical works best · up to {n} MB", { n: stream ? 500 : 200 })}</span>
          </button>
        )}
        <input ref={vInput} type="file" accept="video/mp4,video/quicktime,video/webm,video/*" className="hidden" onChange={(e) => e.target.files?.[0] && pickVideo(e.target.files[0])} />
        {video && (
          <button onClick={() => vInput.current?.click()} className="mt-2 w-full text-center text-sm font-semibold text-brand-600">
            {t("Choose a different video")}
          </button>
        )}
      </div>
      <div className="card space-y-4 p-5">
        {error && <Alert tone="red">{error}</Alert>}
        <div>
          <div className="label">{t("Linked menu item *")}</div>
          <ItemPicker items={items} value={itemId} onChange={setItemId} />
          <p className="mt-1 text-xs text-ink-muted">{t("The reel always shows this item's current name, price and rating, and opens its order screen.")}</p>
        </div>
        <Field label="Caption (optional)">
          <textarea className="input" maxLength={300} value={caption} onChange={(e) => setCaption(e.target.value)} placeholder={t("Smashed to order, every time 🔥")} />
        </Field>
        {preview && <CoverPicker videoUrl={preview} value={poster} onChange={setPoster} />}
        <label className="flex items-center gap-3 text-sm font-semibold">
          <input type="checkbox" checked={publish} disabled={!canPublish} onChange={(e) => setPublish(e.target.checked)} className="h-5 w-5 accent-brand-500" />
          {t("Publish automatically when processing finishes")}
        </label>
        <Button size="lg" block onClick={save} loading={saving} disabled={!assetId || !itemId}>
          {t("Save reel")}
        </Button>
      </div>
    </div>
  );
}
