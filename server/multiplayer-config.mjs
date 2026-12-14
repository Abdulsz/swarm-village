// Multiplayer settings for the local server and the public build.
// No Supabase URL or key reaches any client: every browser call goes to the relay
// (relay/CONTRACT.md), which holds those secrets. The local page reaches the relay
// only through this server's /relay proxy; the public site calls the relay origin.

// Filled in once the relay is deployed; used when SWARM_RELAY_URL is unset.
// The shared harbor everyone joins unless SWARM_RELAY_URL points elsewhere (or is "off").
// The site key and public URL are public by design; they apply only with the default relay.
export const DEFAULT_RELAY_URL = 'https://swarm-village-relay.zakariatimalma.workers.dev';
export const DEFAULT_CAPTCHA_SITE_KEY = '0x4AAAAAAGvMILoN1rUPABZ-';
export const DEFAULT_PUBLIC_URL = 'https://swarm-village.vercel.app';
const usesDefaultRelay = env => env.SWARM_RELAY_URL === undefined || env.SWARM_RELAY_URL === '';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

// The relay's origin, or null when multiplayer is off. Only an https origin is accepted: no path,
// query, fragment or credentials. allowLoopback also accepts http://127.0.0.1:<port> (and
// localhost) for developing against a relay on this machine; the public build never allows it.
export function relayUrl(env = process.env, { allowLoopback = false } = {}) {
  const value = env.SWARM_RELAY_URL;
  if (value === undefined || value === '') return DEFAULT_RELAY_URL;
  if (value === 'off') return null;
  let parsed; try { parsed = new URL(value); } catch { parsed = null; }
  const loopback = allowLoopback && parsed?.protocol === 'http:' && LOOPBACK.has(parsed.hostname);
  if (!parsed || (parsed.protocol !== 'https:' && !loopback) || parsed.username || parsed.password ||
      /[\s\\]/.test(value) || value.replace(/\/$/, '') !== parsed.origin) {
    throw new Error('SWARM_RELAY_URL must be the relay origin, such as https://relay.example.com, without a path or credentials.');
  }
  return parsed.origin;
}

// Earlier versions gave browsers a Supabase URL and publishable key. Those settings are ignored now.
export function legacySupabaseNotice(env = process.env) {
  if (!env.SWARM_SUPABASE_URL && !env.SWARM_SUPABASE_PUBLISHABLE_KEY) return null;
  return 'SWARM_SUPABASE_URL and SWARM_SUPABASE_PUBLISHABLE_KEY are no longer used: clients never receive a Supabase key. ' +
    'Set SWARM_RELAY_URL to the relay origin instead (see relay/CONTRACT.md), and unset the old variables.';
}

// The local page connects only to this server: its own origin (including the /relay proxy) and the
// loopback WebSocket. No remote origin is allowed at all.
export function contentPolicy(port, config) {
  // The local page may show the same Turnstile widget when the relay requires CAPTCHA.
  const captcha = config?.captchaSiteKey ? ' ' + TURNSTILE : '';
  return [
    "default-src 'self'", "script-src 'self' 'unsafe-eval'" + captcha,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: blob:",
    "connect-src 'self' data: ws://127.0.0.1:" + port + " ws://localhost:" + port,
    ...(captcha ? ['frame-src' + captcha] : []),
    "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'",
    "frame-ancestors 'none'", "form-action 'none'",
  ].join('; ');
}

// Cloudflare Turnstile site keys are public (they are embedded in every page that shows the widget).
export function captchaSiteKey(env = process.env) {
  const key = env.SWARM_CAPTCHA_SITE_KEY;
  if (key === undefined || key === '') return usesDefaultRelay(env) ? DEFAULT_CAPTCHA_SITE_KEY : null;
  if (!/^[0-3]x[A-Za-z0-9_-]{20,64}$/.test(key)) throw new Error('SWARM_CAPTCHA_SITE_KEY is not a Cloudflare Turnstile site key.');
  return key;
}

// Origin of the public harbor site, used only to build invite links. Paths are dropped:
// the static site uses absolute asset paths, so it must live at the root of its host.
export function publicSiteUrl(env = process.env) {
  const value = env.SWARM_PUBLIC_URL;
  if (value === undefined || value === '') return usesDefaultRelay(env) ? DEFAULT_PUBLIC_URL : null;
  let parsed; try { parsed = new URL(value); } catch { parsed = null; }
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || /[\s\\]/.test(value)) {
    throw new Error('SWARM_PUBLIC_URL must be an https:// URL without credentials.');
  }
  return parsed.origin;
}

const TURNSTILE = 'https://challenges.cloudflare.com';

// The public site talks to the relay only: no ws:, no loopback, so it can never reach a local village.
// Pixi compiles shader/uniform sync functions at runtime, hence 'unsafe-eval'.
export function webContentPolicy(config) {
  if (typeof config?.relay !== 'string' || !/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/.test(config.relay)) {
    throw new Error('webContentPolicy needs the relay origin.');
  }
  const captcha = config.captchaSiteKey ? ' ' + TURNSTILE : '';
  return [
    "default-src 'self'", "script-src 'self' 'unsafe-eval'" + captcha,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: blob:",
    "connect-src 'self' data: " + config.relay,
    "frame-src " + (captcha ? TURNSTILE : "'none'"),
    "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'",
    "frame-ancestors 'none'", "form-action 'none'", "upgrade-insecure-requests",
  ].join('; ');
}

export function webHeaders(config) {
  return {
    'Content-Security-Policy': webContentPolicy(config),
    'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}
