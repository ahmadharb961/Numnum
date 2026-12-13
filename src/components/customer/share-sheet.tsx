"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Copy, Download, QrCode, Share } from "lucide-react";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { WhatsAppIcon } from "@/components/brand-icons";
import { Button } from "@/components/ui/button";
import { QrCard, saveQrCard } from "@/components/qr-card";
import { useT } from "@/i18n/client";

/**
 * Share a reel, dish or restaurant: WhatsApp first (that's how Lebanon shares), then copy the link,
 * then the phone's own share menu. The link opens straight in the numnum app where it's installed,
 * and shows a picture preview in WhatsApp (see /og/...).
 */
/** A restaurant profile also offers its QR code, which anyone can save and show. */
export type ShareQr = { name: string; logoUrl: string | null; slug: string };

export function ShareSheet({ open, onClose, title, message, path, onShared, qr }: { open: boolean; onClose: () => void; title: string; message: string; path: string; onShared?: (via: "whatsapp" | "copy" | "native") => void; qr?: ShareQr }) {
  const t = useT();
  const toast = useToast();
  const [canNative, setCanNative] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => setCanNative(typeof navigator !== "undefined" && !!navigator.share), []);
  const url = () => `${location.origin}${path}`;

  const done = (via: "whatsapp" | "copy" | "native") => {
    onShared?.(via);
    onClose();
  };

  if (qr && showQr) {
    const info = { url: url(), name: qr.name, logoUrl: qr.logoUrl, slug: qr.slug, scanText: t("Scan to watch our menu and order") };
    return (
      <Sheet open={open} onClose={onClose} title={t("QR code")}>
        <div className="grid gap-3 p-4 pt-1" data-testid="share-qr">
          <QrCard info={info} className="mx-auto w-full max-w-sm" />
          <Button
            block
            loading={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await saveQrCard(info);
              } catch {
                toast(t("The picture couldn't be made. Try again."), "error");
              } finally {
                setSaving(false);
              }
            }}
            data-testid="qr-download"
          >
            <Download className="h-4 w-4" /> {t("Download QR code")}
          </Button>
          <Button block variant="secondary" onClick={() => setShowQr(false)}>
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" /> {t("Back")}
          </Button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} onClose={onClose} title={t("Share")}>
      <div className="grid gap-2 p-4 pt-1" data-testid="share-sheet">
        <a
          href={`https://wa.me/?text=${encodeURIComponent(`${message}\n${typeof location !== "undefined" ? url() : path}`)}`}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => done("whatsapp")}
          className="flex h-14 items-center gap-3 rounded-2xl bg-[#25D366] px-4 text-base font-bold text-white active:scale-[0.98]"
          data-testid="share-whatsapp"
        >
          <WhatsAppIcon className="h-6 w-6" /> {t("Share on WhatsApp")}
        </a>
        <button
          className="flex h-14 items-center gap-3 rounded-2xl bg-black/5 px-4 text-base font-bold active:scale-[0.98]"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url());
              toast(t("Link copied"), "success");
            } catch {
              prompt(t("Copy this link"), url());
            }
            done("copy");
          }}
          data-testid="share-copy"
        >
          <Copy className="h-5 w-5" /> {t("Copy link")}
        </button>
        {qr && (
          <button className="flex h-14 items-center gap-3 rounded-2xl bg-black/5 px-4 text-base font-bold active:scale-[0.98]" onClick={() => setShowQr(true)} data-testid="share-qr-open">
            <QrCode className="h-5 w-5" /> {t("QR code")}
          </button>
        )}
        {canNative && (
          <button
            className="flex h-14 items-center gap-3 rounded-2xl bg-black/5 px-4 text-base font-bold active:scale-[0.98]"
            onClick={async () => {
              try {
                await navigator.share({ title, text: message, url: url() });
                done("native");
              } catch {
                // closed the phone's menu: keep this sheet open
              }
            }}
          >
            <Share className="h-5 w-5" /> {t("More options")}
          </button>
        )}
      </div>
    </Sheet>
  );
}
