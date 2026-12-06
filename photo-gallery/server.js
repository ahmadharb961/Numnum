'use strict';

/*
 * Limited Edition Interiors — a photo catalog with an upload dashboard.
 *
 * No database and no npm packages. Photos are saved as files in DATA_DIR/uploads,
 * and their titles and order live in DATA_DIR/photos.json.
 * The dashboard login comes from ADMIN_USER / ADMIN_PASSWORD (set in .env).
 */

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

// ---------------------------------------------------------------- config --

loadDotEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const PHOTOS_FILE = path.join(DATA_DIR, 'photos.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const SECRET_FILE = path.join(DATA_DIR, '.secret');
const MAX_UPLOAD_BYTES = (Number(process.env.MAX_UPLOAD_MB) || 25) * 1024 * 1024;
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';
const PUBLIC_DIR = path.join(__dirname, 'public');

const ADMIN_SESSION_HOURS = 12;
const VIEWER_SESSION_DAYS = 30;

if (!ADMIN_PASSWORD) {
  console.error('\n  ADMIN_PASSWORD is not set. Copy .env.example to .env and choose a password.\n');
  process.exit(1);
}

function loadDotEnv(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let value = m[2];
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

// ----------------------------------------------------------------- store --

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const SECRET = (() => {
  try { return fs.readFileSync(SECRET_FILE, 'utf8').trim(); } catch {}
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_FILE, s, { mode: 0o600 });
  return s;
})();

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

const DEFAULT_SETTINGS = {
  title: 'Limited Edition Interiors',
  subtitle: 'A collection of interiors',
  visibility: 'public',        // 'public' or 'private'
  viewerPasswordHash: '',      // scrypt hash, used when visibility is 'private'
  viewerVersion: 1,            // bumped when the viewer password changes, to sign everyone out
  watermark: true,             // draw a repeated watermark across every photo
  watermarkText: '',           // empty = "<gallery name> · Confidential"
};

let photos = readJson(PHOTOS_FILE, []);
let settings = { ...DEFAULT_SETTINGS, ...readJson(SETTINGS_FILE, {}) };

// Writes go through one queue so two quick changes can't overwrite each other.
let writeQueue = Promise.resolve();
function save(file, data) {
  writeQueue = writeQueue.then(async () => {
    const tmp = file + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2));
    await fsp.rename(tmp, file);
  });
  return writeQueue;
}
const savePhotos = () => save(PHOTOS_FILE, photos);
const saveSettings = () => save(SETTINGS_FILE, settings);

// ------------------------------------------------------------- passwords --

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 32);
  return salt.toString('hex') + ':' + hash.toString('hex');
}

function checkPassword(pw, stored) {
  if (!stored) return false;
  const [saltHex, hashHex] = stored.split(':');
  const hash = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// --------------------------------------------------------------- session --

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return body + '.' + mac;
}

function verify(token) {
  if (!token || typeof token !== 'string') return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function isSecure(req) {
  return COOKIE_SECURE || req.headers['x-forwarded-proto'] === 'https';
}

function setCookie(req, res, name, value, maxAgeSec) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (isSecure(req)) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie') || [];
  res.setHeader('Set-Cookie', [].concat(prev, parts.join('; ')));
}

function isAdmin(req) {
  const p = verify(parseCookies(req).admin);
  return !!p && p.role === 'admin';
}

function canView(req) {
  if (settings.visibility !== 'private') return true;
  if (isAdmin(req)) return true;
  const p = verify(parseCookies(req).viewer);
  return !!p && p.role === 'viewer' && p.v === settings.viewerVersion;
}

// Slow down password guessing: after 5 wrong tries, an address waits a while.
const failures = new Map();
function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
}
function lockedOut(req) {
  const f = failures.get(clientIp(req));
  return !!f && f.count >= 5 && Date.now() < f.until;
}
function recordFailure(req) {
  const ip = clientIp(req);
  const f = failures.get(ip) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= 5) f.until = Date.now() + Math.min(15 * 60_000, 30_000 * 2 ** (f.count - 5));
  failures.set(ip, f);
}
function clearFailures(req) { failures.delete(clientIp(req)); }

// ----------------------------------------------------------------- utils --

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noimageindex, noarchive',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; " +
    "font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}
const json = (res, status, data) =>
  send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
const redirect = (res, to) => send(res, 303, '', { Location: to });

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readForm(req) {
  return Object.fromEntries(new URLSearchParams((await readBody(req, 16 * 1024)).toString()));
}
async function readJsonBody(req) {
  try { return JSON.parse((await readBody(req, 64 * 1024)).toString() || '{}'); } catch { return {}; }
}

// Work out the image type from the file's first bytes rather than trusting its name.
function detectImage(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (buf.subarray(4, 8).toString('latin1') === 'ftyp' && /^avi[fs]$/.test(buf.subarray(8, 12).toString('latin1'))) return 'avif';
  return null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
};

async function sendFile(res, file, cache) {
  try {
    const stat = await fsp.stat(file);
    if (!stat.isFile()) throw new Error();
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': cache,
    });
    fs.createReadStream(file).pipe(res);
  } catch {
    send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
  }
}

const page = (res, name) => sendFile(res, path.join(PUBLIC_DIR, name), 'no-store');

const cleanTitle = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 200);

// Visitors get no image address at all, only an id the page uses to fetch the scrambled bytes.
const viewerPhoto = (p) => ({ id: p.id, title: p.title, width: p.width, height: p.height });
// The owner's dashboard shows ordinary thumbnails.
const adminPhoto = (p) => ({ ...viewerPhoto(p), src: '/photos/' + p.file });

const publicSettings = () => ({ title: settings.title, subtitle: settings.subtitle });

const watermarkText = () => (settings.watermark ? (settings.watermarkText || `${settings.title} · Confidential`) : '');

// Scramble image bytes with a one-time random key, so what crosses the network
// (and what shows up in the browser's developer tools) is not a usable picture.
function scramble(buf) {
  const key = crypto.randomBytes(64);
  const out = Buffer.allocUnsafe(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = buf[i] ^ key[i & 63] ^ (i * 31 & 255);
  return { out, key: key.toString('base64') };
}

// ---------------------------------------------------------------- routes --

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const m = req.method;

  // Static files (styles, scripts)
  if (m === 'GET' && p.startsWith('/assets/')) {
    const assetsDir = path.join(PUBLIC_DIR, 'assets');
    let rel;
    try { rel = decodeURIComponent(p.slice('/assets/'.length)); } catch { return send(res, 404, 'Not found'); }
    const file = path.resolve(assetsDir, rel);
    if (!file.startsWith(assetsDir + path.sep)) return send(res, 404, 'Not found');
    return sendFile(res, file, 'public, max-age=300');
  }

  // ---- Public gallery
  if (m === 'GET' && p === '/') {
    if (!canView(req)) return redirect(res, '/enter');
    return page(res, 'gallery.html');
  }

  if (m === 'GET' && p === '/api/gallery') {
    if (!canView(req)) return json(res, 401, { error: 'locked' });
    return json(res, 200, { ...publicSettings(), watermark: watermarkText(), photos: photos.map(viewerPhoto) });
  }

  // Photos for visitors: only for the gallery page's own script, never as a normal image link.
  const view = p.match(/^\/api\/view\/([a-f0-9]{24})$/);
  if (m === 'GET' && view) {
    if (!canView(req)) return send(res, 401, 'Locked');
    const dest = req.headers['sec-fetch-dest'];
    if (req.headers['x-requested-with'] !== 'gallery' || (dest && dest !== 'empty')) return send(res, 403, 'Forbidden');
    const photo = photos.find((x) => x.id === view[1]);
    if (!photo) return send(res, 404, 'Not found');
    const buf = await fsp.readFile(path.join(UPLOAD_DIR, photo.file));
    const { out, key } = scramble(buf);
    return send(res, 200, out, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store, private',
      'X-K': key,
    });
  }

  // Plain image files: only the signed-in owner (dashboard thumbnails).
  if (m === 'GET' && p.startsWith('/photos/')) {
    const name = p.slice('/photos/'.length);
    if (!/^[a-f0-9]{24}\.(jpg|png|gif|webp|avif)$/.test(name)) return send(res, 404, 'Not found');
    if (!isAdmin(req)) return send(res, 401, 'Locked');
    return sendFile(res, path.join(UPLOAD_DIR, name), 'no-store, private');
  }

  // ---- Password page for a private gallery
  if (p === '/enter') {
    if (settings.visibility !== 'private' || canView(req)) return redirect(res, '/');
    if (m === 'GET') return page(res, 'enter.html');
    if (m === 'POST') {
      if (lockedOut(req)) return redirect(res, '/enter?error=wait');
      const form = await readForm(req);
      if (!checkPassword(form.password || '', settings.viewerPasswordHash)) {
        recordFailure(req);
        return redirect(res, '/enter?error=1');
      }
      clearFailures(req);
      const maxAge = VIEWER_SESSION_DAYS * 86400;
      setCookie(req, res, 'viewer', sign({ role: 'viewer', v: settings.viewerVersion, exp: Date.now() + maxAge * 1000 }), maxAge);
      return redirect(res, '/');
    }
  }

  if (m === 'GET' && p === '/api/site') return json(res, 200, publicSettings());

  // ---- Dashboard
  if (m === 'GET' && (p === '/admin' || p === '/admin/')) {
    return page(res, isAdmin(req) ? 'admin.html' : 'login.html');
  }

  if (m === 'POST' && p === '/admin/login') {
    if (lockedOut(req)) return redirect(res, '/admin?error=wait');
    const form = await readForm(req);
    const ok = safeEqual(form.username || '', ADMIN_USER) & safeEqual(form.password || '', ADMIN_PASSWORD);
    if (!ok) { recordFailure(req); return redirect(res, '/admin?error=1'); }
    clearFailures(req);
    const maxAge = ADMIN_SESSION_HOURS * 3600;
    setCookie(req, res, 'admin', sign({ role: 'admin', exp: Date.now() + maxAge * 1000 }), maxAge);
    return redirect(res, '/admin');
  }

  if (m === 'POST' && p === '/admin/logout') {
    setCookie(req, res, 'admin', '', 0);
    return redirect(res, '/admin');
  }

  if (p.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return json(res, 401, { error: 'Please sign in again.' });
    // Only accept dashboard changes sent by the dashboard's own scripts.
    if (m !== 'GET' && req.headers['x-requested-with'] !== 'dashboard') return json(res, 403, { error: 'Forbidden' });
    return handleAdminApi(req, res, url, p.slice('/api/admin'.length), m);
  }

  send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
}

async function handleAdminApi(req, res, url, p, m) {
  if (m === 'GET' && p === '/state') {
    return json(res, 200, {
      settings: {
        title: settings.title,
        subtitle: settings.subtitle,
        visibility: settings.visibility,
        hasViewerPassword: !!settings.viewerPasswordHash,
        watermark: settings.watermark,
        watermarkText: settings.watermarkText,
      },
      photos: photos.map(adminPhoto),
      maxUploadMb: MAX_UPLOAD_BYTES / 1024 / 1024,
    });
  }

  // Upload: the request body is the image itself; the title is in the query string.
  if (m === 'POST' && p === '/photos') {
    const buf = await readBody(req, MAX_UPLOAD_BYTES);
    const ext = detectImage(buf);
    if (!ext) return json(res, 415, { error: 'That file is not a JPG, PNG, WebP, GIF or AVIF image.' });
    const id = crypto.randomBytes(12).toString('hex');
    const file = `${id}.${ext}`;
    await fsp.writeFile(path.join(UPLOAD_DIR, file), buf);
    const width = Number(url.searchParams.get('w')) || undefined;
    const height = Number(url.searchParams.get('h')) || undefined;
    const photo = { id, file, title: cleanTitle(url.searchParams.get('title')), width, height, createdAt: new Date().toISOString() };
    photos.unshift(photo);
    await savePhotos();
    return json(res, 201, adminPhoto(photo));
  }

  const one = p.match(/^\/photos\/([a-f0-9]{24})$/);
  if (one) {
    const photo = photos.find((x) => x.id === one[1]);
    if (!photo) return json(res, 404, { error: 'Photo not found.' });
    if (m === 'PATCH') {
      const body = await readJsonBody(req);
      photo.title = cleanTitle(body.title);
      await savePhotos();
      return json(res, 200, adminPhoto(photo));
    }
    if (m === 'DELETE') {
      photos = photos.filter((x) => x.id !== photo.id);
      await savePhotos();
      await fsp.unlink(path.join(UPLOAD_DIR, photo.file)).catch(() => {});
      return json(res, 200, { ok: true });
    }
  }

  if (m === 'PUT' && p === '/order') {
    const { ids } = await readJsonBody(req);
    if (!Array.isArray(ids)) return json(res, 400, { error: 'Bad order.' });
    const byId = new Map(photos.map((x) => [x.id, x]));
    const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
    const rest = photos.filter((x) => !ids.includes(x.id));
    photos = [...ordered, ...rest];
    await savePhotos();
    return json(res, 200, { ok: true });
  }

  if (m === 'PUT' && p === '/settings') {
    const body = await readJsonBody(req);
    if (body.title !== undefined) settings.title = cleanTitle(body.title) || 'Limited Edition Interiors';
    if (body.subtitle !== undefined) settings.subtitle = cleanTitle(body.subtitle);
    if (typeof body.watermark === 'boolean') settings.watermark = body.watermark;
    if (body.watermarkText !== undefined) settings.watermarkText = cleanTitle(body.watermarkText).slice(0, 80);
    if (typeof body.viewerPassword === 'string' && body.viewerPassword.length) {
      if (body.viewerPassword.length < 4) return json(res, 400, { error: 'The viewer password needs at least 4 characters.' });
      settings.viewerPasswordHash = hashPassword(body.viewerPassword);
      settings.viewerVersion += 1;
    }
    if (body.visibility === 'public' || body.visibility === 'private') {
      if (body.visibility === 'private' && !settings.viewerPasswordHash) {
        return json(res, 400, { error: 'Set a viewer password before making the gallery private.' });
      }
      settings.visibility = body.visibility;
    }
    await saveSettings();
    return json(res, 200, { ok: true, hasViewerPassword: !!settings.viewerPasswordHash });
  }

  json(res, 404, { error: 'Not found' });
}

// ---------------------------------------------------------------- server --

http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    if (!res.headersSent) {
      const status = err.status || 500;
      const msg = status === 413 ? `That photo is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.` : 'Something went wrong.';
      if (status === 500) console.error(err);
      json(res, status, { error: msg });
    } else {
      res.destroy();
    }
  });
}).listen(PORT, () => {
  console.log(`\n  Gallery:    http://localhost:${PORT}/`);
  console.log(`  Dashboard:  http://localhost:${PORT}/admin\n`);
});
