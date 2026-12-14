// Swarm Village relay: a Cloudflare Worker between every client and Supabase.
// Contract: relay/CONTRACT.md. Plain ES module, no build step, no runtime deps.

export const VERSION = '1.0.0';

export const MAX_BODY = 8 * 1024;
export const UPSTREAM_TIMEOUT_MS = 8000;
const TURNSTILE_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const AUTH_API_VERSION = '2024-01-01';

export const RPCS = new Set([
  'village_me', 'village_save', 'village_build', 'village_list', 'village_sync',
  'village_say', 'village_leave', 'village_kick', 'village_commons', 'village_match',
  'village_skip', 'village_unmatch', 'village_block', 'village_town_share', 'village_town',
]);

const AUTH_ROUTES = new Set(['guest', 'password', 'signup', 'refresh', 'logout']);
const CAPTCHA_ROUTES = new Set(['guest', 'password', 'signup']);

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const MAX_BEARER = 8192;
const CODE = /^[A-Za-z0-9_.-]{1,64}$/;

const MESSAGES = {
  bad_request: 'The request is invalid.',
  unauthorized: 'Sign in first.',
  not_found: 'Not found.',
  method_not_allowed: 'Method not allowed.',
  payload_too_large: 'The request body is too large.',
  unsupported_media_type: 'Send JSON.',
  rate_limited: 'Too many requests. Try again in a minute.',
  captcha_failed: 'Complete the human check and try again.',
  forbidden_origin: 'This origin is not allowed.',
  upstream_error: 'Could not reach the village. Please try again.',
  not_configured: 'The relay is not configured.',
};

// ---------------------------------------------------------------- responses

class RelayError extends Error {
  constructor(status, code, message = MESSAGES[code] ?? 'Request failed.', headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

const BASE_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'cross-origin',
  vary: 'Origin',
};

function respond(status, body, extra = {}) {
  const headers = new Headers(BASE_HEADERS);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  if (body === undefined) return new Response(null, { status, headers });
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers });
}

function errorBody(code, message) {
  return { code, message };
}

// Upstream text is shown to players by the client only through its own code
// mapping, but keep whatever we pass short and printable anyway.
function cleanMessage(message, fallback) {
  if (typeof message !== 'string') return fallback;
  const text = message.replace(/[\p{Cc}\p{Cf}<>]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  return text || fallback;
}

// ---------------------------------------------------------------- config

function list(value) {
  return String(value ?? '').split(',').map(s => s.trim()).filter(Boolean);
}

function supabaseConfig(env) {
  let url;
  try {
    url = new URL(String(env.SUPABASE_URL ?? ''));
  } catch {
    throw new RelayError(503, 'not_configured');
  }
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  if (url.protocol !== 'https:' || typeof key !== 'string' || !key) throw new RelayError(503, 'not_configured');
  return { origin: url.origin, key };
}

// ---------------------------------------------------------------- request checks

// One IPv6 host usually controls a whole /64, so limit on that prefix, not the address.
function clientIp(request) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = ip.includes('::') && tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// Auth (which mints accounts) fails closed when its limiter is missing or broken, unless
// ALLOW_NO_CAPTCHA=1 marks a development relay. RPCs fail open: the database keeps its own
// per-account limits.
async function rateLimit(binding, request, { strict = false, env = {} } = {}) {
  const closed = strict && env.ALLOW_NO_CAPTCHA !== '1';
  if (!binding || typeof binding.limit !== 'function') {
    if (closed) throw new RelayError(503, 'not_configured');
    return;
  }
  let outcome;
  try {
    outcome = await binding.limit({ key: clientIp(request) });
  } catch {
    if (closed) throw new RelayError(503, 'not_configured');
    return;
  }
  if (outcome && outcome.success === false) {
    throw new RelayError(429, 'rate_limited', undefined, { 'retry-after': '60' });
  }
}

function isJson(request) {
  const type = request.headers.get('content-type');
  if (!type) return false;
  return type.split(';')[0].trim().toLowerCase() === 'application/json';
}

async function readBody(request) {
  if (!isJson(request)) throw new RelayError(415, 'unsupported_media_type');
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    const n = Number(declared);
    if (!Number.isFinite(n) || n < 0) throw new RelayError(400, 'bad_request');
    if (n > MAX_BODY) throw new RelayError(413, 'payload_too_large');
  }
  const bytes = new Uint8Array(MAX_BODY);
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > MAX_BODY) {
        reader.cancel().catch(() => {});
        throw new RelayError(413, 'payload_too_large');
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
  }
  if (size === 0) return {};
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size));
  } catch {
    throw new RelayError(400, 'bad_request');
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new RelayError(400, 'bad_request');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RelayError(400, 'bad_request');
  return value;
}

function bearer(request) {
  const header = request.headers.get('authorization');
  if (!header || header.length > MAX_BEARER) throw new RelayError(401, 'unauthorized');
  const match = BEARER.exec(header);
  if (!match) throw new RelayError(401, 'unauthorized');
  return `Bearer ${match[1]}`;
}

function text(body, field, max, { optional = false } = {}) {
  const value = body[field];
  if (value === undefined || value === null) {
    if (optional) return undefined;
    throw new RelayError(400, 'bad_request');
  }
  if (typeof value !== 'string' || value.length === 0 || value.length > max) throw new RelayError(400, 'bad_request');
  return value;
}

// ---------------------------------------------------------------- upstream

async function upstream(url, init) {
  try {
    return await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  } catch {
    throw new RelayError(502, 'upstream_error');
  }
}

async function readJson(response) {
  let raw;
  try {
    raw = await response.text();
  } catch {
    throw new RelayError(502, 'upstream_error');
  }
  if (raw.trim() === '') return { empty: true };
  try {
    return { empty: false, value: JSON.parse(raw) };
  } catch {
    return { empty: false, invalid: true };
  }
}

// Turn any non-2xx upstream reply into {code, message} with its status kept.
async function upstreamFailure(response, { auth, env }) {
  const { value } = await readJson(response);
  let code;
  let message;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (auth) {
      // GoTrue 2024-01-01 API: {code: "invalid_credentials", msg}; older: {error_code, msg}
      // or OAuth style {error, error_description}.
      code = typeof value.code === 'string' ? value.code
        : typeof value.error_code === 'string' ? value.error_code
          : typeof value.error === 'string' ? value.error : undefined;
      message = value.msg ?? value.message ?? value.error_description;
    } else {
      code = value.code;
      message = value.message;
    }
  }
  const status = response.status;
  if (typeof code !== 'string' || !CODE.test(code)) {
    if (status === 429) code = auth ? 'over_request_rate_limit' : 'rate_limited';
    else if (status >= 500 || status < 400) throw new RelayError(502, 'upstream_error');
    else code = 'upstream_error';
  }
  const safeStatus = status >= 400 && status <= 599 ? status : 502;
  // Server-side failures may describe internals: keep the code, not the text.
  // Database errors can name tables, functions or constraints: RPC callers get the code
  // (which the client maps to its own wording) and a generic message.
  let text = safeStatus >= 500 ? MESSAGES.upstream_error : auth ? cleanMessage(message, 'Request failed.') : 'Request failed.';
  for (const secret of [env.SUPABASE_PUBLISHABLE_KEY, env.TURNSTILE_SECRET, env.SUPABASE_URL]) {
    if (typeof secret === 'string' && secret.length >= 8 && text.includes(secret)) text = 'Request failed.';
  }
  const headers = {};
  const retry = response.headers.get('retry-after');
  if (safeStatus === 429 && retry && /^\d{1,5}$/.test(retry)) headers['retry-after'] = retry;
  throw new RelayError(safeStatus, code, text, headers);
}

function session(value) {
  const user = value?.user;
  if (typeof value?.access_token !== 'string' || typeof value?.refresh_token !== 'string'
    || !user || typeof user.id !== 'string') {
    throw new RelayError(502, 'upstream_error');
  }
  let expiresAt = Number.isInteger(value.expires_at) ? value.expires_at : null;
  if (expiresAt === null && Number.isFinite(value.expires_in)) {
    expiresAt = Math.floor(Date.now() / 1000) + Math.floor(value.expires_in);
  }
  if (expiresAt === null) throw new RelayError(502, 'upstream_error');
  return {
    access_token: value.access_token,
    refresh_token: value.refresh_token,
    expires_at: expiresAt,
    user: { id: user.id, is_anonymous: user.is_anonymous === true },
  };
}

// ---------------------------------------------------------------- captcha

async function verifyCaptcha(env, request, token) {
  const secret = env.TURNSTILE_SECRET;
  if (!secret) {
    if (String(env.ALLOW_NO_CAPTCHA ?? '') === '1') return;
    throw new RelayError(503, 'not_configured');
  }
  const hostnames = list(env.TURNSTILE_HOSTNAMES).map(h => h.toLowerCase());
  if (hostnames.length === 0) throw new RelayError(503, 'not_configured');
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    throw new RelayError(403, 'captcha_failed');
  }
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  const ip = request.headers.get('cf-connecting-ip');
  if (ip) form.append('remoteip', ip);
  const response = await upstream(TURNSTILE_VERIFY, { method: 'POST', body: form });
  if (!response.ok) throw new RelayError(502, 'upstream_error');
  const { value } = await readJson(response);
  if (!value || typeof value !== 'object') throw new RelayError(502, 'upstream_error');
  const hostname = typeof value.hostname === 'string' ? value.hostname.toLowerCase() : '';
  if (value.success !== true || !hostnames.includes(hostname)) throw new RelayError(403, 'captcha_failed');
}

// ---------------------------------------------------------------- handlers

function authHeaders(config, extra = {}) {
  return {
    apikey: config.key,
    'content-type': 'application/json',
    accept: 'application/json',
    'x-supabase-api-version': AUTH_API_VERSION,
    ...extra,
  };
}

async function handleAuth(action, request, env) {
  await rateLimit(env.AUTH_LIMIT, request, { strict: true, env });
  const body = await readBody(request);

  if (action === 'logout') {
    const authorization = bearer(request);
    const config = supabaseConfig(env);
    const response = await upstream(`${config.origin}/auth/v1/logout?scope=local`, {
      method: 'POST',
      headers: authHeaders(config, { authorization }),
    });
    // Like supabase-js, a session that is already gone counts as signed out.
    if (response.ok || [401, 403, 404].includes(response.status)) {
      response.body?.cancel().catch(() => {});
      return respond(204);
    }
    return upstreamFailure(response, { auth: true, env });
  }

  let path;
  let payload;
  if (action === 'refresh') {
    payload = { refresh_token: text(body, 'refresh_token', 1024) };
    path = '/auth/v1/token?grant_type=refresh_token';
  } else {
    const captchaToken = text(body, 'captchaToken', 2048, { optional: true });
    if (action === 'guest') {
      payload = {};
      path = '/auth/v1/signup';
    } else {
      payload = { email: text(body, 'email', 320), password: text(body, 'password', 1024) };
      path = action === 'password' ? '/auth/v1/token?grant_type=password' : '/auth/v1/signup';
    }
    supabaseConfig(env); // fail with not_configured before spending the token
    await verifyCaptcha(env, request, captchaToken);
  }

  const config = supabaseConfig(env);
  const response = await upstream(`${config.origin}${path}`, {
    method: 'POST',
    headers: authHeaders(config),
    body: JSON.stringify(payload),
  });
  if (!response.ok) return upstreamFailure(response, { auth: true, env });
  const { value } = await readJson(response);
  if (action === 'signup' && value && typeof value === 'object' && typeof value.access_token !== 'string') {
    // Email confirmation pending: GoTrue returns the user without a session.
    if (typeof value.id === 'string' || typeof value.user?.id === 'string') return respond(200, { confirmation: true });
    throw new RelayError(502, 'upstream_error');
  }
  return respond(200, session(value));
}

async function handleRpc(name, request, env) {
  if (!RPCS.has(name)) throw new RelayError(404, 'not_found');
  await rateLimit(env.RPC_LIMIT, request);
  const body = await readBody(request);
  const authorization = bearer(request);
  const config = supabaseConfig(env);
  const response = await upstream(`${config.origin}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: config.key,
      authorization,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) return upstreamFailure(response, { auth: false, env });
  if (response.status === 204) {
    response.body?.cancel().catch(() => {});
    return respond(204);
  }
  const result = await readJson(response);
  if (result.empty) return respond(204);
  if (result.invalid) throw new RelayError(502, 'upstream_error');
  return respond(200, result.value);
}

// ---------------------------------------------------------------- routing

function route(pathname) {
  if (pathname === '/v1/health') return { kind: 'health', methods: ['GET'] };
  let match = /^\/v1\/auth\/([a-z]+)$/.exec(pathname);
  if (match && AUTH_ROUTES.has(match[1])) return { kind: 'auth', name: match[1], methods: ['POST'] };
  match = /^\/v1\/rpc\/([a-z_]{1,64})$/.exec(pathname);
  if (match) return { kind: 'rpc', name: match[1], methods: ['POST'] };
  return null;
}

function corsHeaders(origin) {
  return origin ? { 'access-control-allow-origin': origin } : {};
}

async function dispatch(request, env) {
  const url = new URL(request.url);
  const target = route(url.pathname);

  if (request.method === 'OPTIONS') {
    if (!target) throw new RelayError(404, 'not_found');
    return respond(204, undefined, {
      'access-control-allow-methods': [...target.methods, 'OPTIONS'].join(', '),
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-max-age': '86400',
    });
  }
  if (!target) throw new RelayError(404, 'not_found');
  if (!target.methods.includes(request.method)) {
    throw new RelayError(405, 'method_not_allowed', undefined, { allow: [...target.methods, 'OPTIONS'].join(', ') });
  }
  if (target.kind === 'health') return respond(200, { ok: true, version: VERSION });
  if (target.kind === 'auth') return handleAuth(target.name, request, env);
  return handleRpc(target.name, request, env);
}

export async function handle(request, env = {}) {
  const origin = request.headers.get('origin');
  if (origin !== null && !list(env.ALLOWED_ORIGINS).includes(origin)) {
    return respond(403, errorBody('forbidden_origin', MESSAGES.forbidden_origin));
  }
  const cors = corsHeaders(origin);
  let response;
  try {
    response = await dispatch(request, env);
  } catch (error) {
    if (error instanceof RelayError) {
      response = respond(error.status, errorBody(error.code, error.message), error.headers);
    } else {
      response = respond(502, errorBody('upstream_error', MESSAGES.upstream_error));
    }
  }
  for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
  if (origin) response.headers.set('access-control-expose-headers', 'retry-after');
  return response;
}

export default {
  fetch(request, env) {
    return handle(request, env);
  },
};
