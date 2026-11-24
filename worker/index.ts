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
  <meta name="theme-color" content="#06080d" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@600&family=Plus+Jakarta+Sans:wght@400;600;700&family=Space+Grotesk:wght@700&display=swap" rel="stylesheet" />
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
        radial-gradient(ellipse 70% 45% at 85% 10%, rgba(0, 229, 255, 0.12), transparent 60%),
        radial-gradient(ellipse 60% 40% at 50% 100%, rgba(200, 255, 0, 0.08), transparent 60%);
      color: #f8fafc;
      font-family: 'Plus Jakarta Sans', system-ui, -apple-system, Segoe UI, sans-serif;
    }
    .card {
      width: 100%;
      max-width: 400px;
      background: linear-gradient(180deg, rgba(20, 26, 39, 0.92) 0%, rgba(11, 15, 24, 0.96) 100%);
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 22px;
      padding: 28px 24px;
      box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.08),
        0 24px 60px rgba(0, 0, 0, 0.65);
      backdrop-filter: blur(18px);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-family: 'JetBrains Mono', ui-monospace, monospace;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #c8ff00;
      background: rgba(200, 255, 0, 0.1);
      border: 1px solid rgba(200, 255, 0, 0.35);
      padding: 5px 10px;
      border-radius: 999px;
      margin-bottom: 16px;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: #c8ff00;
      box-shadow: 0 0 8px rgba(200, 255, 0, 0.9);
    }
    h1 {
      font-family: 'Space Grotesk', 'Plus Jakarta Sans', system-ui, sans-serif;
      margin: 0 0 6px;
      font-size: 1.42rem;
      letter-spacing: -0.02em;
      line-height: 1.2;
    }
    p.sub {
      margin: 0 0 20px;
      color: #94a3b8;
      font-size: 0.88rem;
      line-height: 1.48;
    }
    label {
      display: block;
      font-size: 0.76rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #94a3b8;
      margin-bottom: 7px;
    }
    input[type="password"] {
      width: 100%;
      padding: 13px 14px;
      border-radius: 12px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: #070a10;
      color: #f8fafc;
      font-size: 1rem;
      outline: none;
      transition: border-color 0.16s, box-shadow 0.16s;
    }
    input[type="password"]:focus {
      border-color: #ff4d2e;
      box-shadow: 0 0 0 3px rgba(255, 77, 46, 0.22);
    }
    button {
      width: 100%;
      margin-top: 15px;
      padding: 13px 16px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 13px;
      background: linear-gradient(135deg, #ff4d2e 0%, #ff7a18 100%);
      color: #fff;
      font-family: inherit;
      font-size: 0.96rem;
      font-weight: 700;
      cursor: pointer;
      box-shadow: 0 8px 24px rgba(255, 77, 46, 0.35);
      transition: filter 0.16s, transform 0.08s;
    }
    button:hover { filter: brightness(1.08); }
    button:active { transform: scale(0.98); }
    .err {
      margin-bottom: 14px;
      padding: 10px 12px;
      border-radius: 11px;
      background: rgba(255, 46, 99, 0.14);
      border: 1px solid rgba(255, 46, 99, 0.45);
      color: #fda4af;
      font-size: 0.86rem;
    }
    .note {
      margin-top: 16px;
      font-size: 0.76rem;
      color: #64748b;
      text-align: center;
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge"><span class="dot"></span> Accesso Privato</div>
    <h1>Treadmill Coach FTMS</h1>
    <p class="sub">Inserisci la tua password personale per sbloccare il pannello Adidas T24c.</p>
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
    <p class="note">Sessione cifrata salvata per 30 giorni su questo dispositivo.</p>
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
