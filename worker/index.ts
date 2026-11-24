interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  AUTH_PASSWORD?: string;
  AUTH_SECRET?: string;
}

const COOKIE_NAME = 'tc_session';
const SESSION_TTL_SEC = 30 * 24 * 60 * 60;
const LOGIN_PATH = '/__auth/login';
const LOGOUT_PATH = '/__auth/logout';

const encoder = new TextEncoder();

async function sha256Bytes(input: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return new Uint8Array(digest);
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function deriveSigningKey(env: Env): Promise<CryptoKey> {
  const keyMaterial = `tc-session-v1:${env.AUTH_SECRET ?? ''}:${env.AUTH_PASSWORD ?? ''}`;
  const rawKey = await sha256Bytes(keyMaterial);
  return crypto.subtle.importKey(
    'raw',
    rawKey,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

async function createSessionToken(env: Env): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const nonceBytes = new Uint8Array(8);
  crypto.getRandomValues(nonceBytes);
  const payload = `v1.${exp}.${toHex(nonceBytes)}`;
  const key = await deriveSigningKey(env);
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return `${payload}.${toHex(new Uint8Array(sig))}`;
}

async function verifySessionToken(token: string, env: Env): Promise<boolean> {
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) {
    return false;
  }
  const providedSig = fromHex(parts[3]);
  if (!providedSig) return false;

  const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const key = await deriveSigningKey(env);
  const expectedSig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(payload)),
  );
  return constantTimeEqual(providedSig, expectedSig);
}

function parseCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return null;
}

function buildSessionCookie(value: string, maxAgeSec: number, isHttps: boolean): string {
  const base = `${COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;
  return isHttps ? `${base}; Secure` : base;
}

function escapeHtml(str: string): string {
  return str
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderLoginPage(errorMsg?: string): string {
  const errorBlock = errorMsg
    ? `<div class="err" role="alert">${escapeHtml(errorMsg)}</div>`
    : '';
  return `<!doctype html>
<html lang="it">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <meta name="theme-color" content="#0b0f17" />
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
      background: radial-gradient(circle at top, #172033 0%, #0b0f17 65%);
      color: #f8fafc;
      font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    }
    .card {
      width: 100%;
      max-width: 390px;
      background: #111827;
      border: 1px solid #1f2937;
      border-radius: 16px;
      padding: 26px 22px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #ff8a65;
      background: rgba(255, 87, 34, 0.12);
      border: 1px solid rgba(255, 87, 34, 0.35);
      padding: 5px 10px;
      border-radius: 999px;
      margin-bottom: 14px;
    }
    h1 {
      margin: 0 0 6px;
      font-size: 1.32rem;
      line-height: 1.25;
    }
    p.sub {
      margin: 0 0 18px;
      color: #94a3b8;
      font-size: 0.9rem;
      line-height: 1.45;
    }
    label {
      display: block;
      font-size: 0.82rem;
      font-weight: 600;
      color: #cbd5e1;
      margin-bottom: 6px;
    }
    input[type="password"] {
      width: 100%;
      padding: 12px 13px;
      border-radius: 10px;
      border: 1px solid #334155;
      background: #0b0f17;
      color: #f8fafc;
      font-size: 1rem;
      outline: none;
    }
    input[type="password"]:focus {
      border-color: #ff5722;
      box-shadow: 0 0 0 3px rgba(255, 87, 34, 0.22);
    }
    button {
      width: 100%;
      margin-top: 14px;
      padding: 12px 16px;
      border: 0;
      border-radius: 10px;
      background: #ff5722;
      color: #fff;
      font-size: 0.98rem;
      font-weight: 700;
      cursor: pointer;
    }
    button:hover { background: #f4511e; }
    .err {
      margin-bottom: 14px;
      padding: 10px 12px;
      border-radius: 10px;
      background: rgba(239, 68, 68, 0.14);
      border: 1px solid rgba(239, 68, 68, 0.45);
      color: #fecaca;
      font-size: 0.88rem;
    }
    .note {
      margin-top: 14px;
      font-size: 0.78rem;
      color: #64748b;
      text-align: center;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">Area Privata</div>
    <h1>Treadmill Coach FTMS</h1>
    <p class="sub">Inserisci la tua password personale per accedere al pannello di allenamento.</p>
    ${errorBlock}
    <form method="POST" action="${LOGIN_PATH}">
      <label for="password">Password</label>
      <input
        id="password"
        name="password"
        type="password"
        autocomplete="current-password"
        placeholder="Password personale"
        required
        autofocus
      />
      <button type="submit">Accedi</button>
    </form>
    <p class="note">Sessione salvata per 30 giorni su questo dispositivo.</p>
  </main>
</body>
</html>`;
}

async function extractSubmittedPassword(request: Request): Promise<string> {
  const contentType = request.headers.get('content-type') || '';
  if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
    try {
      const form = await request.formData();
      const raw = form.get('password');
      return typeof raw === 'string' ? raw : '';
    } catch {
      return '';
    }
  }
  const body = await request.text();
  return new URLSearchParams(body).get('password') ?? '';
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.AUTH_PASSWORD || !env.AUTH_PASSWORD.trim()) {
      return new Response(
        'Accesso protetto non configurato: imposta il secret AUTH_PASSWORD su Cloudflare.',
        {
          status: 503,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        },
      );
    }

    const url = new URL(request.url);
    const isHttps = url.protocol === 'https:';
    const sessionToken = parseCookie(request.headers.get('cookie'), COOKIE_NAME);

    if (url.pathname === LOGOUT_PATH) {
      return new Response(null, {
        status: 303,
        headers: {
          Location: LOGIN_PATH,
          'Set-Cookie': buildSessionCookie('', 0, isHttps),
          'Cache-Control': 'no-store',
        },
      });
    }

    if (url.pathname === LOGIN_PATH) {
      if (request.method === 'GET') {
        if (sessionToken && (await verifySessionToken(sessionToken, env))) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: '/',
              'Cache-Control': 'no-store',
            },
          });
        }
        return new Response(renderLoginPage(), {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Robots-Tag': 'noindex, nofollow',
          },
        });
      }

      if (request.method === 'POST') {
        const submitted = await extractSubmittedPassword(request);
        const [submittedHash, expectedHash] = await Promise.all([
          sha256Bytes(submitted),
          sha256Bytes(env.AUTH_PASSWORD),
        ]);
        const validPassword =
          submitted.length > 0 && constantTimeEqual(submittedHash, expectedHash);

        if (!validPassword) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          return new Response(renderLoginPage('Password errata. Riprova.'), {
            status: 401,
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
              'X-Robots-Tag': 'noindex, nofollow',
            },
          });
        }

        const newToken = await createSessionToken(env);
        return new Response(null, {
          status: 303,
          headers: {
            Location: '/',
            'Set-Cookie': buildSessionCookie(newToken, SESSION_TTL_SEC, isHttps),
            'Cache-Control': 'no-store',
          },
        });
      }

      return new Response('Method Not Allowed', {
        status: 405,
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    const authenticated = sessionToken ? await verifySessionToken(sessionToken, env) : false;
    if (authenticated) {
      const assetResponse = await env.ASSETS.fetch(request);
      const contentType = assetResponse.headers.get('content-type') || '';
      if (contentType.includes('text/html')) {
        const headers = new Headers(assetResponse.headers);
        headers.set('Cache-Control', 'private, no-store');
        headers.set('X-Robots-Tag', 'noindex, nofollow');
        return new Response(assetResponse.body, {
          status: assetResponse.status,
          statusText: assetResponse.statusText,
          headers,
        });
      }
      return assetResponse;
    }

    const acceptsHtml = (request.headers.get('accept') || '').includes('text/html');
    if (request.method === 'GET' && (acceptsHtml || url.pathname === '/')) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: LOGIN_PATH,
          'Cache-Control': 'no-store',
        },
      });
    }

    return new Response('Accesso richiesto', {
      status: 401,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  },
};
