"use client";

import { useState } from "react";
import { Copy, Download, Printer, Share } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { QrCard, qrCardPng, saveQrCard, type QrCardInfo } from "@/components/qr-card";
import { useT } from "@/i18n/client";

export function RestaurantQr({ url, name, logoUrl, slug, svg }: { url: string; name: string; logoUrl: string | null; slug: string; svg?: string }) {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState<"download" | "print" | null>(null);
  const info: QrCardInfo = { url, name, logoUrl, slug, scanText: t("Scan to watch our menu and order") };

  async function download() {
    setBusy("download");
    try {
      await saveQrCard(info);
    } catch {
      toast(t("The picture couldn't be made. Try again."), "error");
    } finally {
      setBusy(null);
    }
  }

  async function print() {
    // Opened before the picture is made, so the browser doesn't treat it as an unwanted pop-up.
    const w = window.open("", "_blank");
    if (!w) return toast(t("Allow pop-ups to print"), "error");
    setBusy("print");
    try {
      const blob = await qrCardPng(info);
      const src = await new Promise<string>((ok) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result));
        r.readAsDataURL(blob);
      });
      w.document.write(`<!doctype html><title>${name.replace(/</g, "&lt;")}</title><style>@page{margin:12mm}body{margin:0;display:grid;place-items:center;min-height:100vh}img{width:120mm;max-width:100%}</style><img src="${src}" onload="setTimeout(()=>print(),200)">`);
      w.document.close();
    } catch {
      w.close();
      toast(t("The picture couldn't be made. Try again."), "error");
    } finally {
      setBusy(null);
    }
  }

  async function copy() {
    await navigator.clipboard?.writeText(url).catch(() => {});
    toast(t("Link copied"), "success");
  }

  async function shareLink() {
    if (navigator.share) await navigator.share({ title: name, url }).catch(() => {});
    else await copy();
  }

  return (
    <div className="grid gap-6 md:grid-cols-[minmax(0,22rem)_1fr] md:items-start">
      <QrCard info={info} initialSvg={svg} />
      <div className="space-y-3">
        <Button block onClick={download} loading={busy === "download"} disabled={!!busy} data-testid="qr-download">
          <Download className="h-4 w-4" /> {t("Download QR code")}
        </Button>
        <Button block variant="secondary" onClick={print} loading={busy === "print"} disabled={!!busy}>
          <Printer className="h-4 w-4" /> {t("Print")}
        </Button>
        <div className="grid grid-cols-2 gap-3">
          <Button variant="secondary" onClick={shareLink}>
            <Share className="h-4 w-4" /> {t("Share link")}
          </Button>
          <Button variant="secondary" onClick={copy}>
            <Copy className="h-4 w-4" /> {t("Copy link")}
          </Button>
        </div>
        <div className="card p-4 text-sm text-ink-muted">
          <p className="font-semibold text-ink">{t("Where to use it")}</p>
          <ul className="mt-2 list-disc space-y-1 ps-5">
            <li>{t("On every table and at the cashier")}</li>
            <li>{t("On delivery bags and boxes")}</li>
            <li>{t("In your Instagram story and bio link")}</li>
            <li>{t("On your door and menu board")}</li>
          </ul>
          <p className="mt-3">{t("Customers can also open this QR code from the Share button on your profile.")}</p>
        </div>
      </div>
    </div>
  );
}
