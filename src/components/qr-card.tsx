"use client";

import { useEffect, useState } from "react";

/**
 * A restaurant's numnum QR code, designed like a social-app profile code: rounded dots, rounded
 * corner eyes and the numnum mark in the middle. The same drawing is used on screen (SVG) and in
 * the picture people save or print (a 1080×1350 PNG, Instagram post size).
 */

const BRAND = "#ff5412";
const BRAND_LIGHT = "#ff8a3d";
const INK = "#1d1d1f";
const LOGO_PATH = "/logo/numnum-stack-white.svg";

let logoMarkup: Promise<string> | null = null;
/** The white numnum mark as inline SVG markup, so the code's SVG stays self-contained. */
function numnumMark() {
  logoMarkup ??= fetch(LOGO_PATH)
    .then((r) => (r.ok ? r.text() : ""))
    .then((s) => s.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, ""))
    .catch(() => "");
  return logoMarkup;
}

/** The QR code as an SVG string. Error correction H: the mark in the middle hides some dots. */
export async function qrSvg(url: string): Promise<string> {
  const QR = await import("qrcode");
  const qr = QR.create(url, { errorCorrectionLevel: "H" });
  const n = qr.modules.size;
  const m = 2; // quiet zone
  const S = n + m * 2;
  const isEye = (r: number, c: number) => (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
  const hole = Math.ceil(n * 0.24) | 1; // odd, so it centres on the grid
  const h0 = (n - hole) / 2;
  const inHole = (r: number, c: number) => r >= h0 && r < h0 + hole && c >= h0 && c < h0 + hole;

  // Softly rounded squares: they look designed, and unlike round dots every phone scanner reads them.
  const k = 0.3;
  const dot = (x: number, y: number) => `M${x + k} ${y}h${1 - 2 * k}a${k} ${k} 0 0 1 ${k} ${k}v${1 - 2 * k}a${k} ${k} 0 0 1 -${k} ${k}h-${1 - 2 * k}a${k} ${k} 0 0 1 -${k} -${k}v-${1 - 2 * k}a${k} ${k} 0 0 1 ${k} -${k}z`;
  let dots = "";
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (qr.modules.get(r, c) && !isEye(r, c) && !inHole(r, c)) dots += dot(c + m, r + m);

  const eye = (x: number, y: number) =>
    `<rect x="${x + 0.5}" y="${y + 0.5}" width="6" height="6" rx="1.9" fill="none" stroke="${INK}" stroke-width="1"/>` +
    `<rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx="0.9" fill="${INK}"/>`;

  const b = hole + 1.2; // the mark's badge, slightly bigger than the hole
  const bx = (S - b) / 2;
  const mark = await numnumMark();
  const markW = b * 0.62;
  const markH = (markW * 548) / 913;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" shape-rendering="geometricPrecision">` +
    `<defs><linearGradient id="qrg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${BRAND_LIGHT}"/><stop offset="1" stop-color="${BRAND}"/></linearGradient></defs>` +
    `<rect width="${S}" height="${S}" fill="#fff"/>` +
    `<path d="${dots}" fill="${INK}"/>` +
    eye(m, m) +
    eye(m + n - 7, m) +
    eye(m, m + n - 7) +
    `<rect x="${bx}" y="${bx}" width="${b}" height="${b}" rx="${b * 0.28}" fill="url(#qrg)" stroke="#fff" stroke-width="0.5"/>` +
    (mark ? `<svg x="${(S - markW) / 2}" y="${(S - markH) / 2}" width="${markW}" height="${markH}" viewBox="0 0 913 548">${mark}</svg>` : "") +
    `</svg>`
  );
}

const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

function loadImage(src: string, cors: boolean) {
  return new Promise<HTMLImageElement>((ok, no) => {
    const img = new Image();
    if (cors) img.crossOrigin = "anonymous";
    img.onload = () => ok(img);
    img.onerror = no;
    img.src = src;
  });
}

export type QrCardInfo = { url: string; name: string; logoUrl: string | null; slug: string; scanText: string };

/** The card as a PNG: orange background, white card, logo, name, the code, then the numnum logo. */
async function drawCard(info: QrCardInfo, withLogo: boolean): Promise<Blob> {
  const W = 1080, H = 1350;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d")!;
  const font = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans Arabic", sans-serif';

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, BRAND_LIGHT);
  bg.addColorStop(1, BRAND);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(255,255,255,0.08)";
  ctx.beginPath();
  ctx.arc(W - 60, 120, 260, 0, Math.PI * 2);
  ctx.arc(40, H - 140, 220, 0, Math.PI * 2);
  ctx.fill();

  // the white card
  const top = 230, bottom = 1185;
  ctx.shadowColor = "rgba(0,0,0,0.18)";
  ctx.shadowBlur = 50;
  ctx.shadowOffsetY = 16;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.roundRect(90, top, W - 180, bottom - top, 64);
  ctx.fill();
  ctx.shadowColor = "transparent";

  // the restaurant's logo, on the card's top edge
  const R = 92;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(W / 2, top, R + 12, 0, Math.PI * 2);
  ctx.fill();
  const logo = withLogo && info.logoUrl ? await loadImage(info.logoUrl, true).catch(() => null) : null;
  ctx.save();
  ctx.beginPath();
  ctx.arc(W / 2, top, R, 0, Math.PI * 2);
  ctx.clip();
  if (logo) {
    const s = Math.max((R * 2) / logo.width, (R * 2) / logo.height);
    ctx.drawImage(logo, W / 2 - (logo.width * s) / 2, top - (logo.height * s) / 2, logo.width * s, logo.height * s);
  } else {
    ctx.fillStyle = BRAND;
    ctx.fillRect(W / 2 - R, top - R, R * 2, R * 2);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `900 84px ${font}`;
    ctx.fillText(info.name.trim().charAt(0).toUpperCase(), W / 2, top + 4);
  }
  ctx.restore();

  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = INK;
  ctx.font = `800 60px ${font}`;
  let name = info.name;
  while (ctx.measureText(name).width > W - 300 && name.length > 4) name = name.slice(0, -2).trimEnd() + "…";
  ctx.fillText(name, W / 2, top + R + 92);
  ctx.fillStyle = "#86868b";
  ctx.font = `600 32px ${font}`;
  ctx.fillText(info.url.replace(/^https?:\/\//, ""), W / 2, top + R + 142);

  const q = 560;
  const qr = await loadImage(svgUrl(await qrSvg(info.url)), false);
  ctx.drawImage(qr, (W - q) / 2, top + R + 168, q, q);

  ctx.fillStyle = INK;
  ctx.font = `700 38px ${font}`;
  ctx.fillText(info.scanText, W / 2, bottom - 56);

  const mark = await loadImage(LOGO_PATH, false).catch(() => null);
  if (mark) ctx.drawImage(mark, W / 2 - 85, 1218, 170, 102);

  return new Promise<Blob>((ok, no) => {
    try {
      c.toBlob((b) => (b ? ok(b) : no(new Error("png"))), "image/png");
    } catch (e) {
      no(e); // a logo that doesn't allow drawing taints the canvas: the caller retries without it
    }
  });
}

export function qrCardPng(info: QrCardInfo) {
  return drawCard(info, true).catch(() => drawCard(info, false));
}

/** Saves the card: the share menu on phones (Save image / Instagram), a download elsewhere. */
export async function saveQrCard(info: QrCardInfo) {
  const blob = await qrCardPng(info);
  const file = new File([blob], `numnum-${info.slug}-qr.png`, { type: "image/png" });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: info.name });
      return;
    } catch (e) {
      if ((e as Error)?.name === "AbortError") return; // closed the menu
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** The card on screen; it matches the saved picture. */
export function QrCard({ info, className }: { info: QrCardInfo; className?: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void qrSvg(info.url).then((s) => live && setSvg(s));
    return () => {
      live = false;
    };
  }, [info.url]);

  return (
    <div className={`relative overflow-hidden rounded-[2rem] bg-gradient-to-br from-[#ff8a3d] to-brand-500 px-5 pb-5 pt-14 ${className ?? ""}`} data-testid="qr-card">
      <span className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10" />
      <span className="pointer-events-none absolute -bottom-12 -left-12 h-36 w-36 rounded-full bg-white/10" />
      <div className="relative flex flex-col items-center rounded-3xl bg-white px-5 pb-5 pt-12 text-center shadow-xl">
        <div className="absolute -top-9 grid h-[4.5rem] w-[4.5rem] place-items-center overflow-hidden rounded-full bg-brand-500 text-3xl font-black text-white ring-[5px] ring-white">
          {info.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={info.logoUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            info.name.trim().charAt(0).toUpperCase()
          )}
        </div>
        <div className="line-clamp-2 text-xl font-black text-ink">{info.name}</div>
        <div className="mt-0.5 break-all text-xs font-semibold text-ink-muted">{info.url.replace(/^https?:\/\//, "")}</div>
        <div className="mt-3 aspect-square w-full max-w-64">
          {svg ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={svgUrl(svg)} alt={`QR code: ${info.url}`} className="h-full w-full" data-testid="qr-image" />
          ) : (
            <div className="h-full w-full animate-pulse rounded-2xl bg-black/5" />
          )}
        </div>
        <div className="mt-3 text-sm font-bold text-ink">{info.scanText}</div>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={LOGO_PATH} alt="numnum" className="relative mx-auto mt-4 h-9" />
    </div>
  );
}
