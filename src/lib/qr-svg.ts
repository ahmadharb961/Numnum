// The numnum QR code as an SVG string, shared by the server (drawn with the page) and the browser.

const BRAND = "#ff5412";
const BRAND_LIGHT = "#ff8a3d";
const INK = "#1d1d1f";

/** The QR code as an SVG string. Error correction H: the mark in the middle hides some dots. */
export function buildQrSvg(QR: typeof import("qrcode"), url: string, mark: string): string {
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
