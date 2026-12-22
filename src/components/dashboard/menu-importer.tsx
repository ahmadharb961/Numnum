"use client";

import { useRef, useState, type ReactNode } from "react";
import Link from "@/components/link";
import { Camera, CheckCircle2, FileSpreadsheet, FileText, Globe, ImageOff, Link2, QrCode, X } from "lucide-react";
import { previewOmegaAction, importOmegaAction, readMenuPhotosAction, readMenuPdfAction, readMenuLinkAction, importMenuPhotosAction, previewWebAction, importWebAction } from "@/actions/menu";
import { formatMoney, parseAmount } from "@/lib/money";
import { omegaSlug } from "@/lib/omega-menu";
import { MAX_MENU_PHOTOS } from "@/lib/menu-photo";
import { Button, buttonClass } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/misc";
import { useT } from "@/i18n/client";
import { cn } from "@/lib/utils";

type Preview = Extract<Awaited<ReturnType<typeof previewOmegaAction>>, { ok: true }>["data"] & { currencyGuessed?: boolean };
type Result = { created: number; updated: number; photos: number; noPhoto: number };
type Source = "omega" | "web" | "photos" | "pdf" | "link";
type Method = "link" | "website" | "photos" | "pdf" | "csv";
const MAX_PDF_MB = 20;
type Edit = { name?: string; price?: string };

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

/** Phone photos are often 5–12 MB: shrink each to a sharp 1600 px JPEG before sending. */
async function shrinkPhoto(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error("photo"))), "image/jpeg", 0.85));
  } finally {
    bitmap.close();
  }
}

export function MenuImporter({ photosAvailable, csv }: { photosAvailable: boolean; csv: ReactNode }) {
  const t = useT();
  const [method, setMethod] = useState<Method>("link");
  const [link, setLink] = useState("");
  const [shots, setShots] = useState<{ file: File; url: string }[]>([]);
  const [pdf, setPdf] = useState<File | null>(null);
  const [busy, setBusy] = useState<"scan" | "load" | "read" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<Source>("omega");
  const [menu, setMenu] = useState<Preview | null>(null);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [result, setResult] = useState<Result | null>(null);
  const qrInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const pdfInput = useRef<HTMLInputElement>(null);

  function choose(m: Method) {
    setMethod(m);
    setError(null);
    setMenu(null);
  }

  function show(src: Source, data: Preview) {
    setSource(src);
    setMenu(data);
    setEdits({});
    setKeep(new Set(data.sections.flatMap((s) => s.dishes.map((d) => d.id))));
  }

  /** Omega links and online stores are read exactly; any other page is read by AI (when it's switched on). */
  async function loadLink(value = link) {
    setError(null);
    const v = value.trim();
    if (!v) return;
    setBusy("load");
    try {
      if (omegaSlug(v)) {
        const res = await previewOmegaAction(v);
        if (!res.ok) return setError(t(res.error));
        return show("omega", res.data);
      }
      // A website (Shopify, WooCommerce or a menu published as data) comes in exactly, with photos.
      const web = await previewWebAction(v);
      if (web.ok) return show("web", web.data);
      if (!("notFound" in web && web.notFound)) return setError(t(web.error));
      if (!photosAvailable) return setError(t("We couldn't find the menu on this website. Take photos of your menu, upload its PDF, or use a CSV file instead."));
      const res = await readMenuLinkAction(v);
      if (!res.ok) return setError(t(res.error));
      show("link", res.data);
    } finally {
      setBusy(null);
    }
  }

  async function onQrPhoto(file: File) {
    setError(null);
    setBusy("scan");
    const text = await readQr(file).catch(() => null);
    setBusy(null);
    if (!text) return setError(t("No QR code found in this photo. Hold the camera closer, straight on the code, and try again."));
    setLink(text);
    if (!/^https?:\/\//i.test(text.trim()) && !omegaSlug(text)) return setError(t("This QR code doesn't open a menu link."));
    await loadLink(text);
  }

  function addShots(files: FileList | null) {
    setError(null);
    const add = [...(files ?? [])].filter((f) => f.type.startsWith("image/"));
    const next = [...shots, ...add.map((file) => ({ file, url: URL.createObjectURL(file) }))];
    if (next.length > MAX_MENU_PHOTOS) setError(t("Send at most {n} photos at a time", { n: MAX_MENU_PHOTOS }));
    setShots(next.slice(0, MAX_MENU_PHOTOS));
  }

  async function readPhotos() {
    setError(null);
    setBusy("read");
    try {
      const form = new FormData();
      for (const s of shots) form.append("photos", await shrinkPhoto(s.file), "menu.jpg");
      const res = await readMenuPhotosAction(form);
      if (!res.ok) return setError(t(res.error));
      show("photos", res.data);
    } catch {
      setError(t("The photos couldn't be sent. Check your connection and try again."));
    } finally {
      setBusy(null);
    }
  }

  async function readPdf() {
    if (!pdf) return;
    setError(null);
    if (pdf.size > MAX_PDF_MB * 1024 * 1024) return setError(t("The PDF is larger than 20 MB. Send only the menu pages, or take photos instead."));
    setBusy("read");
    try {
      const form = new FormData();
      form.append("pdf", pdf, "menu.pdf");
      const res = await readMenuPdfAction(form);
      if (!res.ok) return setError(t(res.error));
      show("pdf", res.data);
    } catch {
      setError(t("The file couldn't be sent. Check your connection and try again."));
    } finally {
      setBusy(null);
    }
  }

  async function runImport() {
    if (!menu) return;
    setError(null);
    let res;
    if (source === "omega" || source === "web") {
      setBusy("import");
      res = source === "omega" ? await importOmegaAction(link, [...keep]) : await importWebAction(link, [...keep]);
    } else {
      const dishes = [];
      for (const s of menu.sections)
        for (const d of s.dishes) {
          if (!keep.has(d.id)) continue;
          const e = edits[d.id] ?? {};
          const price = e.price !== undefined ? Number(e.price.replace(",", ".")) : d.price;
          const name = (e.name ?? d.name).trim();
          if (!name || !(price > 0)) return setError(t("Check the name and price of {dish}", { dish: d.name }));
          dishes.push({ sku: d.sku, section: s.name, name, description: d.description, price });
        }
      setBusy("import");
      res = await importMenuPhotosAction(dishes, source);
    }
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
      <div className="card p-5" data-testid="import-done">
        <div className="flex items-center gap-2 text-lg font-bold">
          <CheckCircle2 className="h-6 w-6 text-green-600" /> {t("Menu imported")}
        </div>
        <p className="mt-2 text-sm">{t("{created} dishes added · {updated} updated", { created: result.created, updated: result.updated })}</p>
        {result.photos > 0 && <p className="mt-1 text-sm text-ink-muted">{t("{n} photos are being copied in the background. They'll appear on your dishes within a few minutes.", { n: result.photos })}</p>}
        {result.noPhoto > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-800" data-testid="no-photo-notice">
            <ImageOff className="h-5 w-5 shrink-0" />
            <span className="flex-1">{t("{n} dishes have no photo, so they are saved as drafts and not published. Add a photo to each one to show it to customers.", { n: result.noPhoto })}</span>
            <Link href="/dashboard/menu/photos" className={buttonClass("primary", "sm")}>
              {t("Add photos")}
            </Link>
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-3">
          <Link href="/dashboard/menu" className={buttonClass("secondary")}>
            {t("Open my menu")}
          </Link>
          <Button
            variant="secondary"
            onClick={() => {
              setResult(null);
              setMenu(null);
              setShots([]);
              setPdf(null);
            }}
          >
            {t("Import more")}
          </Button>
        </div>
      </div>
    );
  }

  const dishes = menu?.sections.flatMap((s) => s.dishes) ?? [];
  const existing = new Set(menu?.existingIds ?? []);
  const editable = source !== "omega" && source !== "web";
  const methods: { id: Method; icon: typeof QrCode; label: string; hint: string }[] = [
    { id: "link", icon: QrCode, label: t("QR code or link"), hint: t("Your online menu") },
    { id: "website", icon: Globe, label: t("Website"), hint: t("Shopify, WooCommerce or your site") },
    { id: "photos", icon: Camera, label: t("Photos"), hint: t("Of your printed menu") },
    { id: "pdf", icon: FileText, label: t("PDF file"), hint: t("Your menu as a PDF") },
    { id: "csv", icon: FileSpreadsheet, label: t("CSV file"), hint: t("From a spreadsheet") },
  ];
  const aiOff = <p className="mt-1 text-sm text-ink-muted">{t("Coming soon: we'll read the dishes and prices for you.")}</p>;
  return (
    <div className="space-y-4">
      <div className="card p-5">
        <h2 className="font-bold">{t("How do you want to add your menu?")}</h2>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5" role="tablist">
          {methods.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={method === m.id}
              data-testid={`method-${m.id}`}
              onClick={() => choose(m.id)}
              className={cn("flex flex-col items-start gap-1 rounded-xl border p-3 text-start transition", method === m.id ? "border-brand-500 bg-brand-50" : "border-black/10 hover:bg-black/5")}
            >
              <m.icon className={cn("h-5 w-5", method === m.id ? "text-brand-600" : "text-ink-muted")} />
              <span className="text-sm font-semibold">{m.label}</span>
              <span className="text-xs text-ink-muted">{m.hint}</span>
            </button>
          ))}
        </div>

        {method === "link" && (
          <div className="mt-5" data-testid="omega-importer">
            <p className="text-sm text-ink-muted">{t("Scan the QR code your customers use, or paste your menu's link. Omega Software menus come in exactly, with their photos.")}</p>
            <form
              className="mt-3 flex flex-col gap-2 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                void loadLink();
              }}
            >
              <div className="relative flex-1">
                <Link2 className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
                <input className="input ps-9" value={link} onChange={(e) => setLink(e.target.value)} placeholder={t("Your menu link")} inputMode="url" autoCapitalize="none" autoCorrect="off" data-testid="omega-link" />
              </div>
              <Button type="submit" loading={busy === "load"} disabled={!!busy || !link.trim()} data-testid="omega-load">
                {t("Load menu")}
              </Button>
              <Button type="button" variant="secondary" loading={busy === "scan"} disabled={!!busy} onClick={() => qrInput.current?.click()}>
                <Camera className="h-4 w-4" /> {t("Scan QR code")}
              </Button>
              <input
                ref={qrInput}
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
            {busy === "load" && !omegaSlug(link) && photosAvailable && <p className="mt-2 text-sm text-ink-muted">{t("Reading your menu… this takes about 30 seconds.")}</p>}
          </div>
        )}

        {method === "website" && (
          <div className="mt-5" data-testid="website-importer">
            <p className="text-sm text-ink-muted">{t("Paste your website or online store link. Shopify and WooCommerce stores come in exactly: dishes, prices, descriptions, ingredients and photos.")}</p>
            <form
              className="mt-3 flex flex-col gap-2 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                void loadLink();
              }}
            >
              <div className="relative flex-1">
                <Globe className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
                <input className="input ps-9" value={link} onChange={(e) => setLink(e.target.value)} placeholder={t("yourrestaurant.com")} inputMode="url" autoCapitalize="none" autoCorrect="off" data-testid="website-link" />
              </div>
              <Button type="submit" loading={busy === "load"} disabled={!!busy || !link.trim()} data-testid="website-load">
                {t("Load menu")}
              </Button>
            </form>
            {busy === "load" && <p className="mt-2 text-sm text-ink-muted">{t("Reading your website… this can take up to a minute.")}</p>}
          </div>
        )}

        {method === "photos" && (
          <div className="mt-5" data-testid="photo-importer">
            {photosAvailable ? (
              <>
                <p className="text-sm text-ink-muted">{t("Take a clear photo of each page, straight on and in good light. We read the dishes and prices for you to check before anything is saved.")}</p>
                <p className="mt-1.5 text-sm font-semibold text-ink-soft">{t("A full menu? Add every page: up to {n} photos, taken one by one or picked from your gallery several at once.", { n: MAX_MENU_PHOTOS })}</p>
                {shots.length > 0 && (
                  <ul className="mt-3 flex flex-wrap gap-2">
                    {shots.map((s, i) => (
                      <li key={s.url} className="relative">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={s.url} alt={t("Page {n}", { n: i + 1 })} className="h-20 w-16 rounded-lg object-cover" />
                        <button type="button" aria-label={t("Remove")} className="absolute -end-1.5 -top-1.5 grid h-6 w-6 place-items-center rounded-full bg-ink text-white" onClick={() => setShots(shots.filter((x) => x !== s))}>
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <Button type="button" variant="secondary" disabled={!!busy || shots.length >= MAX_MENU_PHOTOS} onClick={() => photoInput.current?.click()}>
                    <Camera className="h-4 w-4" /> {shots.length ? t("Add more pages ({n} of {max})", { n: shots.length, max: MAX_MENU_PHOTOS }) : t("Add menu photos")}
                  </Button>
                  <Button type="button" loading={busy === "read"} disabled={!!busy || !shots.length} onClick={readPhotos} data-testid="photo-read">
                    {shots.length > 1 ? t("Read my menu ({n} pages)", { n: shots.length }) : t("Read my menu")}
                  </Button>
                  <input ref={photoInput} type="file" accept="image/*" multiple className="hidden" data-testid="photo-input" onChange={(e) => (addShots(e.target.files), (e.target.value = ""))} />
                </div>
                {busy === "read" && <p className="mt-2 text-sm text-ink-muted">{t("Reading your menu… this takes about 30 seconds.")}</p>}
              </>
            ) : (
              aiOff
            )}
          </div>
        )}

        {method === "pdf" && (
          <div className="mt-5" data-testid="pdf-importer">
            {photosAvailable ? (
              <>
                <p className="text-sm text-ink-muted">{t("Upload your menu as a PDF (up to 20 MB). We read the dishes and prices for you to check before anything is saved.")}</p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Button type="button" variant="secondary" disabled={!!busy} onClick={() => pdfInput.current?.click()}>
                    <FileText className="h-4 w-4" /> {pdf ? t("Choose another PDF") : t("Choose PDF")}
                  </Button>
                  {pdf && <span className="min-w-0 flex-1 truncate text-sm font-semibold">{pdf.name}</span>}
                  <Button type="button" loading={busy === "read"} disabled={!!busy || !pdf} onClick={readPdf} data-testid="pdf-read">
                    {t("Read my menu")}
                  </Button>
                  <input
                    ref={pdfInput}
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    data-testid="pdf-input"
                    onChange={(e) => {
                      setPdf(e.target.files?.[0] ?? null);
                      setError(null);
                      e.target.value = "";
                    }}
                  />
                </div>
                {busy === "read" && <p className="mt-2 text-sm text-ink-muted">{t("Reading your menu… this takes about 30 seconds.")}</p>}
              </>
            ) : (
              aiOff
            )}
          </div>
        )}

        {method === "csv" && <div className="mt-5">{csv}</div>}
      </div>

      {error && <Alert tone="red">{error}</Alert>}

      {menu && (
        <div className="card p-5" data-testid="omega-preview">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-lg font-bold">{menu.restaurantName || t("Your menu")}</h3>
            <span className="text-sm text-ink-muted">
              {editable
                ? t("{n} dishes · prices in {c}", { n: dishes.length, c: menu.currency ?? menu.currencyLabel })
                : t("{n} dishes · {p} with photos · prices in {c}", { n: dishes.length, p: dishes.filter((d) => d.photoUrl).length, c: menu.currency ?? menu.currencyLabel })}
            </span>
          </div>
          {menu.currencyProblem && (
            <Alert tone="red" className="mt-3">
              {t(menu.currencyProblem)}
            </Alert>
          )}
          {editable && <p className="mt-2 text-sm text-ink-muted">{t("Check every name and price against your menu and fix anything that's wrong. Untick anything you don't want.")}</p>}
          {menu.currencyGuessed && !menu.currencyProblem && <p className="mt-1 text-sm text-amber-700">{t("The menu doesn't show a currency, so prices are taken as {c}.", { c: menu.currency ?? "" })}</p>}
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
                    {s.dishes.map((d) => {
                      const e = edits[d.id] ?? {};
                      const setEdit = (patch: Edit) => setEdits({ ...edits, [d.id]: { ...e, ...patch } });
                      return (
                        <li key={d.id} className="flex items-center gap-3 py-2 text-sm">
                          <input type="checkbox" aria-label={d.name} className="h-5 w-5 shrink-0 accent-brand-500" checked={keep.has(d.id)} onChange={(ev) => toggle([d.id], ev.target.checked)} />
                          {!editable &&
                            (d.photoUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={d.photoUrl} alt="" loading="lazy" className="h-12 w-12 shrink-0 rounded-lg bg-black/5 object-cover" />
                            ) : (
                              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-black/5 text-ink-muted" title={t("No photo")}>
                                <ImageOff className="h-4 w-4" />
                              </span>
                            ))}
                          <span className="min-w-0 flex-1">
                            {editable ? (
                              <>
                                <input className="input h-9 py-1 font-semibold" value={e.name ?? d.name} onChange={(ev) => setEdit({ name: ev.target.value })} maxLength={120} aria-label={t("Dish name")} />
                                <span className="mt-1 flex items-center gap-2">
                                  <span className="line-clamp-2 flex-1 text-ink-muted">{d.description}</span>
                                  <input className="input h-9 w-24 shrink-0 py-1 text-end font-semibold" value={e.price ?? String(d.price)} onChange={(ev) => setEdit({ price: ev.target.value })} inputMode="decimal" aria-label={t("Price")} />
                                </span>
                              </>
                            ) : (
                              <span className="block font-semibold">
                                {d.name}
                                {d.nameAr && d.nameAr !== d.name && (
                                  <span className="ms-2 font-normal text-ink-muted" dir="rtl">
                                    {d.nameAr}
                                  </span>
                                )}
                              </span>
                            )}
                            {!editable && d.description && <span className="mt-0.5 line-clamp-1 block text-ink-muted">{d.description}</span>}
                            {d.ingredients && <span className="mt-0.5 line-clamp-1 block text-xs text-ink-muted">{t("Ingredients: {list}", { list: d.ingredients })}</span>}
                          </span>
                          {existing.has(d.id) && <Badge tone="blue">{t("Update")}</Badge>}
                          {!editable && <span className="shrink-0 font-semibold">{menu.currency ? formatMoney(parseAmount(d.price, menu.currency) ?? 0, menu.currency) : `${d.price} ${menu.currencyLabel}`}</span>}
                        </li>
                      );
                    })}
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
