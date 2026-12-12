"use client";

import { useRef, useState } from "react";
import Link from "@/components/link";
import { Camera, CheckCircle2, Link2, QrCode } from "lucide-react";
import { previewOmegaAction, importOmegaAction } from "@/actions/menu";
import { formatMoney, parseAmount } from "@/lib/money";
import { omegaSlug } from "@/lib/omega-menu";
import { Button, buttonClass } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/misc";
import { useT } from "@/i18n/client";

type Preview = Extract<Awaited<ReturnType<typeof previewOmegaAction>>, { ok: true }>["data"];
type Result = Extract<Awaited<ReturnType<typeof importOmegaAction>>, { ok: true }>["data"];

/** Reads the link inside a photo of a QR code: the phone's own reader when it has one, jsQR otherwise. */
async function readQr(file: File): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  try {
    const Detector = (globalThis as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (s: ImageBitmap) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
    if (Detector) {
      const found = await new Detector({ formats: ["qr_code"] }).detect(bitmap).catch(() => []);
      if (found[0]?.rawValue) return found[0].rawValue;
    }
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const { default: jsQR } = await import("jsqr");
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(img.data, img.width, img.height)?.data ?? null;
  } finally {
    bitmap.close();
  }
}

export function OmegaImporter() {
  const t = useT();
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState<"scan" | "load" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<Preview | null>(null);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<Result | null>(null);
  const camera = useRef<HTMLInputElement>(null);

  async function load(value = link) {
    setError(null);
    if (!omegaSlug(value)) {
      setError(t("This isn't an Omega menu link. It should look like menu.omegasoftware.ca/your-restaurant"));
      return;
    }
    setBusy("load");
    const res = await previewOmegaAction(value);
    setBusy(null);
    if (!res.ok) return setError(t(res.error));
    setMenu(res.data);
    setKeep(new Set(res.data.sections.flatMap((s) => s.dishes.map((d) => d.id))));
  }

  async function onQrPhoto(file: File) {
    setError(null);
    setBusy("scan");
    const text = await readQr(file).catch(() => null);
    setBusy(null);
    if (!text) return setError(t("No QR code found in this photo. Hold the camera closer, straight on the code, and try again."));
    setLink(text);
    if (!omegaSlug(text)) return setError(t("This QR code opens {link}, which isn't an Omega menu.", { link: text.slice(0, 120) }));
    await load(text);
  }

  async function runImport() {
    if (!menu) return;
    setError(null);
    setBusy("import");
    const res = await importOmegaAction(link, [...keep]);
    setBusy(null);
    if (!res.ok) return setError(t(res.error));
    setResult(res.data);
  }

  function toggle(ids: string[], on: boolean) {
    const s = new Set(keep);
    for (const id of ids) {
      if (on) s.add(id);
      else s.delete(id);
    }
    setKeep(s);
  }

  if (result) {
    return (
      <div className="card p-5" data-testid="omega-done">
        <div className="flex items-center gap-2 text-lg font-bold">
          <CheckCircle2 className="h-6 w-6 text-green-600" /> {t("Menu imported")}
        </div>
        <p className="mt-2 text-sm">{t("{created} dishes added · {updated} updated", { created: result.created, updated: result.updated })}</p>
        {result.photos > 0 && <p className="mt-1 text-sm text-ink-muted">{t("{n} photos are being copied in the background. They'll appear on your dishes within a few minutes.", { n: result.photos })}</p>}
        <div className="mt-4 flex flex-wrap gap-3">
          <Link href="/dashboard/menu" className={buttonClass("primary")}>
            {t("Open my menu")}
          </Link>
          <Button
            variant="secondary"
            onClick={() => {
              setResult(null);
              setMenu(null);
            }}
          >
            {t("Import another link")}
          </Button>
        </div>
      </div>
    );
  }

  const dishes = menu?.sections.flatMap((s) => s.dishes) ?? [];
  const existing = new Set(menu?.existingIds ?? []);
  return (
    <div className="card p-5" data-testid="omega-importer">
      <div className="flex items-center gap-2 font-bold">
        <QrCode className="h-5 w-5" /> {t("Import from your QR menu")}
      </div>
      <p className="mt-1 text-sm text-ink-muted">{t("Scan the QR code your customers use, or paste its link. Dishes, prices, descriptions and photos come in automatically. Works with Omega Software menus.")}</p>

      <form
        className="mt-4 flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <div className="relative flex-1">
          <Link2 className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
          <input className="input ps-9" value={link} onChange={(e) => setLink(e.target.value)} placeholder="menu.omegasoftware.ca/your-restaurant" inputMode="url" autoCapitalize="none" autoCorrect="off" data-testid="omega-link" />
        </div>
        <Button type="submit" loading={busy === "load"} disabled={!!busy || !link.trim()} data-testid="omega-load">
          {t("Load menu")}
        </Button>
        <Button type="button" variant="secondary" loading={busy === "scan"} disabled={!!busy} onClick={() => camera.current?.click()}>
          <Camera className="h-4 w-4" /> {t("Scan QR code")}
        </Button>
        <input
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void onQrPhoto(f);
          }}
        />
      </form>

      {error && (
        <Alert tone="red" className="mt-3">
          {error}
        </Alert>
      )}

      {menu && (
        <div className="mt-5" data-testid="omega-preview">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-lg font-bold">{menu.restaurantName}</h3>
            <span className="text-sm text-ink-muted">
              {t("{n} dishes · {p} with photos · prices in {c}", { n: dishes.length, p: dishes.filter((d) => d.photoUrl).length, c: menu.currency ?? menu.currencyLabel })}
            </span>
          </div>
          {menu.currencyProblem && (
            <Alert tone="red" className="mt-3">
              {t(menu.currencyProblem)}
            </Alert>
          )}
          {menu.existingIds.length > 0 && <p className="mt-2 text-sm text-ink-muted">{t("{n} of these dishes are already on numnum from an earlier import: their prices and descriptions will be updated. Photos you added are kept.", { n: menu.existingIds.length })}</p>}

          <div className="mt-4 max-h-[32rem] space-y-4 overflow-auto rounded-xl border border-black/5 p-3">
            {menu.sections.map((s) => {
              const ids = s.dishes.map((d) => d.id);
              const all = ids.every((id) => keep.has(id));
              return (
                <section key={s.name}>
                  <label className="flex items-center gap-2 font-semibold">
                    <input type="checkbox" className="h-5 w-5 accent-brand-500" checked={all} onChange={(e) => toggle(ids, e.target.checked)} />
                    {s.name} <span className="text-sm font-normal text-ink-muted">({s.dishes.length})</span>
                  </label>
                  <ul className="mt-2 divide-y divide-black/5">
                    {s.dishes.map((d) => (
                      <li key={d.id}>
                        <label className="flex items-center gap-3 py-2 text-sm">
                          <input type="checkbox" className="h-5 w-5 shrink-0 accent-brand-500" checked={keep.has(d.id)} onChange={(e) => toggle([d.id], e.target.checked)} />
                          {d.photoUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={d.photoUrl} alt="" loading="lazy" className="h-12 w-12 shrink-0 rounded-lg bg-black/5 object-cover" />
                          ) : (
                            <span className="h-12 w-12 shrink-0 rounded-lg bg-black/5" />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="block font-semibold">
                              {d.name}
                              {d.nameAr && d.nameAr !== d.name && (
                                <span className="ms-2 font-normal text-ink-muted" dir="rtl">
                                  {d.nameAr}
                                </span>
                              )}
                            </span>
                            {d.description && <span className="line-clamp-1 text-ink-muted">{d.description}</span>}
                          </span>
                          {existing.has(d.id) && <Badge tone="blue">{t("Update")}</Badge>}
                          <span className="shrink-0 font-semibold">{menu.currency ? formatMoney(parseAmount(d.price, menu.currency) ?? 0, menu.currency) : `${d.price} ${menu.currencyLabel}`}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button onClick={runImport} loading={busy === "import"} disabled={!!busy || !keep.size || !!menu.currencyProblem} data-testid="omega-import">
              {t("Import {n} dishes", { n: keep.size })}
            </Button>
            <span className="text-sm text-ink-muted">{t("Nothing is deleted. You can edit any dish after importing.")}</span>
          </div>
        </div>
      )}
    </div>
  );
}
