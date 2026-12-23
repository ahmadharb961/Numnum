import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import QR from "qrcode";
import { buildQrSvg } from "@/lib/qr-svg";

let mark: Promise<string> | null = null;
/** The white numnum mark's inner SVG, read once from /public. */
function numnumMark() {
  mark ??= readFile(path.join(process.cwd(), "public/logo/numnum-stack-white.svg"), "utf8")
    .then((s) => s.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, ""))
    .catch(() => "");
  return mark;
}

/** The QR code drawn on the server, so it arrives with the page. */
export async function qrSvgServer(url: string) {
  return buildQrSvg(QR, url, await numnumMark());
}
