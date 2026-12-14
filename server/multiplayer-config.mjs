import fs from 'node:fs';

// Only a Supabase Cloud origin and browser-safe publishable key may reach the UI.
export function multiplayerConfig(file, env = process.env) {
  let url = env.SWARM_SUPABASE_URL, key = env.SWARM_SUPABASE_PUBLISHABLE_KEY;
  if (url === undefined && key === undefined) {
    try { ({ url, key } = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))); }
    catch { return null; }
  }
  if (typeof url !== 'string' || !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url)) return null;
  if (typeof key !== 'string' || !/^sb_publishable_[a-zA-Z0-9_-]{20,150}$/.test(key)) return null;
  return { url, key };
}

export function contentPolicy(port, config) {
  const remote = config ? ' ' + config.url : '';
  // The local page may show the same Turnstile widget when the shared project requires CAPTCHA.
  const captcha = config?.captchaSiteKey ? ' ' + TURNSTILE : '';
  return [
    "default-src 'self'", "script-src 'self' 'unsafe-eval'" + captcha,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: blob:",
    "connect-src 'self' data: ws://127.0.0.1:" + port + " ws://localhost:" + port + remote + captcha,
    ...(captcha ? ['frame-src' + captcha] : []),
    "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'",
    "frame-ancestors 'none'", "form-action 'none'",
  ].join('; ');
}

// Cloudflare Turnstile site keys are public (they are embedded in every page that shows the widget).
export function captchaSiteKey(env = process.env) {
  const key = env.SWARM_CAPTCHA_SITE_KEY;
  if (key === undefined || key === '') return null;
  if (!/^[0-3]x[A-Za-z0-9_-]{20,64}$/.test(key)) throw new Error('SWARM_CAPTCHA_SITE_KEY is not a Cloudflare Turnstile site key.');
  return key;
}

// Origin of the public harbor site, used only to build invite links. Paths are dropped:
// the static site uses absolute asset paths, so it must live at the root of its host.
export function publicSiteUrl(env = process.env) {
  const value = env.SWARM_PUBLIC_URL;
  if (value === undefined || value === '') return null;
  let parsed; try { parsed = new URL(value); } catch { parsed = null; }
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || /[\s\\]/.test(value)) {
    throw new Error('SWARM_PUBLIC_URL must be an https:// URL without credentials.');
  }
  return parsed.origin;
}

const TURNSTILE = 'https://challenges.cloudflare.com';

// The public site talks to Supabase only: no ws:, no loopback, so it can never reach a local village.
// Pixi compiles shader/uniform sync functions at runtime, hence 'unsafe-eval'.
export function webContentPolicy(config) {
  if (!config?.url) throw new Error('webContentPolicy needs a Supabase origin.');
  const captcha = config.captchaSiteKey ? ' ' + TURNSTILE : '';
  return [
    "default-src 'self'", "script-src 'self' 'unsafe-eval'" + captcha,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: blob:",
    "connect-src 'self' data: " + config.url + captcha,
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
