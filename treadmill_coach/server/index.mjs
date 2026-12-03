import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

function loadAddonOptions() {
  try {
    const raw = fsSync.readFileSync('/data/options.json', 'utf8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

const addonOptions = loadAddonOptions();
const PORT = Number(process.env.PORT || 8080);
const AUTH_PASSWORD = String(addonOptions.auth_password || process.env.AUTH_PASSWORD || '').trim();
const AUTH_SECRET = String(addonOptions.auth_secret || process.env.AUTH_SECRET || '').trim();
const SUPERVISOR_TOKEN = (process.env.SUPERVISOR_TOKEN || '').trim();
const HA_TOKEN = (process.env.HA_TOKEN || SUPERVISOR_TOKEN).trim();
const HA_URL = (process.env.HA_URL || (SUPERVISOR_TOKEN ? 'http://supervisor/core' : ''))
  .trim()
  .replace(/\/+$/, '');
const WORKOUTS_FILE = fsSync.existsSync('/data')
  ? '/data/workouts.json'
  : path.resolve(process.cwd(), '.workouts-local.json');

function isTrustedIngress(req) {
  if (!req.headers['x-ingress-path']) return false;
  const remote = String(req.socket?.remoteAddress || '');
  return remote === '172.30.32.2' || remote === '::ffff:172.30.32.2';
}

const COOKIE_NAME = 'tc_session';
const SESSION_TTL_SEC = 30 * 24 * 60 * 60;
const LOGIN_PATH = '/__auth/login';
const LOGOUT_PATH = '/__auth/logout';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

async function resolveStaticDir() {
  const candidates = [
    process.env.STATIC_DIR,
    '/app/public',
    path.resolve('.cloudflare/output/v1/workers/default/assets'),
    path.resolve('dist'),
  ].filter(Boolean);

  for (const dir of candidates) {
    try {
      const stat = await fs.stat(path.join(dir, 'index.html'));
      if (stat.isFile()) return path.resolve(dir);
    } catch {
      // Try next candidate
    }
  }
  return path.resolve('dist');
}

function sha256Buffer(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest();
}

function deriveSigningKey() {
  return sha256Buffer(`tc-session-v1:${AUTH_SECRET}:${AUTH_PASSWORD}`);
}

function createSessionToken() {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const nonce = crypto.randomBytes(8).toString('hex');
  const payload = `v1.${exp}.${nonce}`;
  const sig = crypto.createHmac('sha256', deriveSigningKey()).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || !AUTH_PASSWORD) return false;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return false;

  let provided;
  try {
    provided = Buffer.from(parts[3], 'hex');
  } catch {
    return false;
  }
  const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const expected = crypto.createHmac('sha256', deriveSigningKey()).update(payload).digest();
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

function parseCookie(cookieHeader, name) {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    if (part.slice(0, eqIdx).trim() === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return null;
}

function isRequestHttps(req) {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  if (xfProto.includes('https')) return true;
  return Boolean(req.socket && 'encrypted' in req.socket && req.socket.encrypted);
}

function buildSessionCookie(value, maxAgeSec, isHttps) {
  const base = `${COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;
  return isHttps ? `${base}; Secure` : base;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderLoginPage(errorMsg) {
  const errorBlock = errorMsg
    ? `<div class="err" role="alert">${escapeHtml(errorMsg)}</div>`
    : '';
  return `<!doctype html>
<html lang="it">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <meta name="theme-color" content="#06080d" />
  <title>Treadmill Coach FTMS — Accesso Privato</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      display: grid;
      place-items: center;
      padding: 20px;
      background-color: #06080d;
      background-image:
        radial-gradient(ellipse 80% 50% at 20% 0%, rgba(255, 77, 46, 0.18), transparent 60%),
        radial-gradient(ellipse 70% 45% at 85% 10%, rgba(0, 229, 255, 0.12), transparent 60%);
      color: #f8fafc;
      font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    }
    .card {
      width: 100%;
      max-width: 400px;
      background: linear-gradient(180deg, rgba(20, 26, 39, 0.92) 0%, rgba(11, 15, 24, 0.96) 100%);
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 22px;
      padding: 28px 24px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #c8ff00;
      background: rgba(200, 255, 0, 0.1);
      border: 1px solid rgba(200, 255, 0, 0.35);
      padding: 5px 10px;
      border-radius: 999px;
      margin-bottom: 16px;
    }
    h1 { margin: 0 0 6px; font-size: 1.4rem; }
    p.sub { margin: 0 0 20px; color: #94a3b8; font-size: 0.88rem; line-height: 1.45; }
    label { display: block; font-size: 0.76rem; font-weight: 700; color: #94a3b8; margin-bottom: 7px; text-transform: uppercase; }
    input[type="password"] {
      width: 100%;
      padding: 13px 14px;
      border-radius: 12px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: #070a10;
      color: #f8fafc;
      font-size: 1rem;
      outline: none;
    }
    input[type="password"]:focus { border-color: #ff4d2e; }
    button {
      width: 100%;
      margin-top: 15px;
      padding: 13px 16px;
      border: 0;
      border-radius: 13px;
      background: linear-gradient(135deg, #ff4d2e 0%, #ff7a18 100%);
      color: #fff;
      font-size: 0.96rem;
      font-weight: 700;
      cursor: pointer;
    }
    .err {
      margin-bottom: 14px;
      padding: 10px 12px;
      border-radius: 11px;
      background: rgba(255, 46, 99, 0.14);
      border: 1px solid rgba(255, 46, 99, 0.45);
      color: #fda4af;
      font-size: 0.86rem;
    }
    .note { margin-top: 16px; font-size: 0.76rem; color: #64748b; text-align: center; }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">Area Privata Locale</div>
    <h1>Treadmill Coach FTMS</h1>
    <p class="sub">Inserisci la tua password personale per sbloccare il pannello Adidas T24c.</p>
    ${errorBlock}
    <form method="POST" action="${LOGIN_PATH}">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" placeholder="Password personale" required autofocus />
      <button type="submit">Accedi</button>
    </form>
    <p class="note">Sessione salvata per 30 giorni su questo dispositivo.</p>
  </main>
</body>
</html>`;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readBodyText(req, maxBytes = 65536) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJsonBody(req) {
  const raw = await readBodyText(req);
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

async function haFetch(apiPath, options = {}) {
  if (!HA_URL || !HA_TOKEN) {
    throw new Error('HA_URL o HA_TOKEN non configurati nel container.');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(`${HA_URL}${apiPath}`, {
      ...options,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${HA_TOKEN}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`HA HTTP ${res.status}: ${txt.slice(0, 140)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchHaStateSafe(entityId) {
  if (!entityId) return null;
  try {
    return await haFetch(`/api/states/${encodeURIComponent(entityId)}`);
  } catch {
    return null;
  }
}

function parseNumericState(st) {
  if (!st || st.state === 'unavailable' || st.state === 'unknown') return undefined;
  const n = Number(st.state);
  return Number.isFinite(n) ? n : undefined;
}

async function handleHaApi(req, res, url) {
  if (url.pathname === '/api/ha/status' && req.method === 'GET') {
    if (!HA_URL || !HA_TOKEN) {
      return sendJson(res, 200, {
        configured: false,
        reachable: false,
        message: 'Imposta HA_URL e HA_TOKEN in .env.docker per collegare Home Assistant.',
      });
    }
    try {
      await haFetch('/api/');
      return sendJson(res, 200, {
        configured: true,
        reachable: true,
        message: SUPERVISOR_TOKEN
          ? 'Connesso a Home Assistant (Supervisor Add-on)'
          : 'Connesso a Home Assistant locale',
      });
    } catch (err) {
      return sendJson(res, 200, {
        configured: true,
        reachable: false,
        message: `Home Assistant non raggiungibile: ${err.message}`,
      });
    }
  }

  if (url.pathname === '/api/ha/entities' && req.method === 'GET') {
    try {
      const states = await haFetch('/api/states');
      const allowedDomains = new Set(['sensor', 'light', 'climate', 'media_player']);
      const entities = (Array.isArray(states) ? states : [])
        .filter((s) => {
          const domain = String(s.entity_id || '').split('.')[0];
          if (!allowedDomains.has(domain)) return false;
          if (domain === 'sensor') {
            const dc = s.attributes?.device_class;
            return dc === 'temperature' || dc === 'humidity' || dc === 'carbon_dioxide';
          }
          return true;
        })
        .map((s) => {
          const domain = String(s.entity_id).split('.')[0];
          const supportedModes = Array.isArray(s.attributes?.supported_color_modes)
            ? s.attributes.supported_color_modes
            : [];
          return {
            entityId: s.entity_id,
            name: String(s.attributes?.friendly_name || s.entity_id),
            domain,
            state: String(s.state ?? 'unknown'),
            unit: s.attributes?.unit_of_measurement,
            deviceClass: s.attributes?.device_class,
            supportsColor:
              domain === 'light' &&
              supportedModes.some((m) => ['rgb', 'rgbw', 'rgbww', 'hs', 'xy'].includes(m)),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      return sendJson(res, 200, { entities });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  if (url.pathname === '/api/ha/room' && req.method === 'GET') {
    const tempId = url.searchParams.get('temp') || '';
    const humId = url.searchParams.get('humidity') || '';
    const co2Id = url.searchParams.get('co2') || '';
    const lightId = url.searchParams.get('light') || '';
    const climateId = url.searchParams.get('climate') || '';
    const mediaId = url.searchParams.get('media') || '';

    const [tempSt, humSt, co2St, lightSt, climateSt, mediaSt] = await Promise.all([
      fetchHaStateSafe(tempId),
      fetchHaStateSafe(humId),
      fetchHaStateSafe(co2Id),
      fetchHaStateSafe(lightId),
      fetchHaStateSafe(climateId),
      fetchHaStateSafe(mediaId),
    ]);

    const lightSnapshot = lightSt
      ? {
          state: lightSt.state === 'on' ? 'on' : 'off',
          brightness:
            typeof lightSt.attributes?.brightness === 'number'
              ? lightSt.attributes.brightness
              : undefined,
          rgb_color:
            Array.isArray(lightSt.attributes?.rgb_color) &&
            lightSt.attributes.rgb_color.length === 3
              ? lightSt.attributes.rgb_color
              : undefined,
        }
      : undefined;

    return sendJson(res, 200, {
      tempC: parseNumericState(tempSt),
      humidityPct: parseNumericState(humSt),
      co2Ppm: parseNumericState(co2St),
      lightState: lightSt?.state,
      lightSnapshot,
      climateState: climateSt?.state,
      climateTempC:
        typeof climateSt?.attributes?.temperature === 'number'
          ? climateSt.attributes.temperature
          : undefined,
      mediaState: mediaSt?.state,
      mediaTitle: mediaSt?.attributes?.media_title,
      mediaArtist: mediaSt?.attributes?.media_artist,
    });
  }

  if (url.pathname === '/api/ha/light-sync' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const entityId = String(body.entityId || '');
      if (!entityId.startsWith('light.')) {
        return sendJson(res, 400, { error: 'entityId light.* richiesto' });
      }
      if (body.action === 'restore' && body.snapshot) {
        if (body.snapshot.state === 'off') {
          await haFetch('/api/services/light/turn_off', {
            method: 'POST',
            body: JSON.stringify({ entity_id: entityId }),
          });
        } else {
          const payload = {
            entity_id: entityId,
            transition: 1,
            ...(typeof body.snapshot.brightness === 'number'
              ? { brightness: body.snapshot.brightness }
              : {}),
            ...(Array.isArray(body.snapshot.rgb_color)
              ? { rgb_color: body.snapshot.rgb_color }
              : {}),
          };
          await haFetch('/api/services/light/turn_on', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
        }
        return sendJson(res, 200, { ok: true });
      }

      const rgb = Array.isArray(body.rgb) ? body.rgb : [16, 225, 125];
      const brightnessPct = Math.max(5, Math.min(100, Number(body.brightnessPct) || 55));
      await haFetch('/api/services/light/turn_on', {
        method: 'POST',
        body: JSON.stringify({
          entity_id: entityId,
          rgb_color: rgb,
          brightness_pct: brightnessPct,
          transition: 1,
        }),
      });
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  if (url.pathname === '/api/ha/climate' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const entityId = String(body.entityId || '');
      if (!entityId.startsWith('climate.')) {
        return sendJson(res, 400, { error: 'entityId climate.* richiesto' });
      }
      if (body.action === 'off') {
        await haFetch('/api/services/climate/turn_off', {
          method: 'POST',
          body: JSON.stringify({ entity_id: entityId }),
        });
      } else {
        const mode = String(body.mode || 'fan_only');
        await haFetch('/api/services/climate/set_hvac_mode', {
          method: 'POST',
          body: JSON.stringify({ entity_id: entityId, hvac_mode: mode }),
        });
        if (typeof body.targetTempC === 'number') {
          await haFetch('/api/services/climate/set_temperature', {
            method: 'POST',
            body: JSON.stringify({ entity_id: entityId, temperature: body.targetTempC }),
          });
        }
      }
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  if (url.pathname === '/api/ha/media' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const entityId = String(body.entityId || '');
      if (!entityId.startsWith('media_player.')) {
        return sendJson(res, 400, { error: 'entityId media_player.* richiesto' });
      }
      const action = String(body.action || 'play_pause');
      const serviceMap = {
        play_pause: 'media_play_pause',
        next: 'media_next_track',
        previous: 'media_previous_track',
      };
      if (action === 'volume' && typeof body.volume === 'number') {
        await haFetch('/api/services/media_player/volume_set', {
          method: 'POST',
          body: JSON.stringify({
            entity_id: entityId,
            volume_level: Math.max(0, Math.min(1, body.volume)),
          }),
        });
      } else {
        const svc = serviceMap[action] || 'media_play_pause';
        await haFetch(`/api/services/media_player/${svc}`, {
          method: 'POST',
          body: JSON.stringify({ entity_id: entityId }),
        });
      }
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  if (url.pathname === '/api/ha/telemetry' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const rawStatus = String(body.status || 'idle');
      const normalizedStatus =
        rawStatus === 'running' || rawStatus === 'paused' ? rawStatus : 'idle';
      await haFetch('/api/states/sensor.treadmill_coach_live', {
        method: 'POST',
        body: JSON.stringify({
          state: normalizedStatus,
          attributes: {
            friendly_name: 'Treadmill Coach Live',
            icon: 'mdi:run-fast',
            speed_kmh: Number(body.speedKmh) || 0,
            incline_pct: Number(body.inclinePct) || 0,
            heart_rate_bpm: Math.round(Number(body.heartRateBpm) || 0),
            pace_label: String(body.paceLabel || '--'),
            distance_km: Number(body.distanceKm) || 0,
            elapsed_s: Math.round(Number(body.elapsedS) || 0),
            step_label: String(body.stepLabel || ''),
            updated_at: new Date().toISOString(),
          },
        }),
      });
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  return sendJson(res, 404, { error: 'Not Found' });
}

async function serveStatic(staticDir, reqPath, res) {
  const cleanPath = decodeURIComponent(reqPath.split('?')[0]);
  const relPath = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
  let targetPath = path.resolve(staticDir, relPath);

  if (targetPath !== staticDir && !targetPath.startsWith(staticDir + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let data;
  try {
    const stat = await fs.stat(targetPath);
    if (stat.isDirectory()) {
      targetPath = path.join(targetPath, 'index.html');
    }
    data = await fs.readFile(targetPath);
  } catch {
    targetPath = path.join(staticDir, 'index.html');
    try {
      data = await fs.readFile(targetPath);
    } catch {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
  }

  const ext = path.extname(targetPath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const isHtml = mime.startsWith('text/html');
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': isHtml ? 'no-store' : 'public, max-age=31536000, immutable',
  });
  res.end(data);
}

const staticDir = await resolveStaticDir();

const server = http.createServer(async (req, res) => {
  const host = req.headers.host || 'localhost';
  const url = new URL(req.url || '/', `http://${host}`);
  const isHttps = isRequestHttps(req);

  if (url.pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      haConfigured: Boolean(HA_URL && HA_TOKEN),
      authEnabled: Boolean(AUTH_PASSWORD),
    });
  }

  if (AUTH_PASSWORD && !isTrustedIngress(req)) {
    const token = parseCookie(req.headers.cookie, COOKIE_NAME);
    if (url.pathname === LOGOUT_PATH) {
      res.writeHead(303, {
        Location: LOGIN_PATH,
        'Set-Cookie': buildSessionCookie('', 0, isHttps),
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    if (url.pathname === LOGIN_PATH) {
      if (req.method === 'GET') {
        if (verifySessionToken(token)) {
          res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(renderLoginPage());
        return;
      }

      if (req.method === 'POST') {
        const raw = await readBodyText(req).catch(() => '');
        const submitted = new URLSearchParams(raw).get('password') || '';
        const ok =
          submitted.length > 0 &&
          crypto.timingSafeEqual(sha256Buffer(submitted), sha256Buffer(AUTH_PASSWORD));
        if (!ok) {
          await new Promise((r) => setTimeout(r, 300));
          res.writeHead(401, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(renderLoginPage('Password errata. Riprova.'));
          return;
        }
        res.writeHead(303, {
          Location: '/',
          'Set-Cookie': buildSessionCookie(createSessionToken(), SESSION_TTL_SEC, isHttps),
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      res.writeHead(405);
      res.end('Method Not Allowed');
      return;
    }

    if (!verifySessionToken(token)) {
      const acceptsHtml = String(req.headers.accept || '').includes('text/html');
      if (req.method === 'GET' && (acceptsHtml || url.pathname === '/')) {
        res.writeHead(302, { Location: LOGIN_PATH, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      res.writeHead(401, { 'Cache-Control': 'no-store' });
      res.end('Accesso richiesto');
      return;
    }
  }

  if (url.pathname === '/api/workouts') {
    if (req.method === 'GET') {
      try {
        const raw = await fs.readFile(WORKOUTS_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        return sendJson(res, 200, {
          workouts: Array.isArray(parsed?.workouts) ? parsed.workouts : [],
          updatedAt: parsed?.updatedAt || null,
        });
      } catch {
        return sendJson(res, 200, { workouts: [], updatedAt: null });
      }
    }
    if (req.method === 'PUT') {
      try {
        const raw = await readBodyText(req, 512 * 1024);
        const body = raw ? JSON.parse(raw) : {};
        if (!Array.isArray(body.workouts)) {
          return sendJson(res, 400, { error: 'workouts array richiesto' });
        }
        const payload = {
          workouts: body.workouts,
          updatedAt: new Date().toISOString(),
        };
        await fs.writeFile(WORKOUTS_FILE, JSON.stringify(payload, null, 2), 'utf8');
        return sendJson(res, 200, { ok: true, count: body.workouts.length });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  }

  if (url.pathname.startsWith('/api/ha/')) {
    return handleHaApi(req, res, url);
  }

  return serveStatic(staticDir, url.pathname, res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(
    `Treadmill Coach server listening on :${PORT} (static: ${staticDir}, HA: ${HA_URL ? 'configured' : 'off'}, auth: ${AUTH_PASSWORD ? 'on' : 'off'})`,
  );
});
