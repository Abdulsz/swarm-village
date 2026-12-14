// Tests for the Cloudflare Worker relay (relay/src/index.js), run directly in Node.
// Supabase and Turnstile are stubbed through globalThis.fetch; nothing leaves the machine.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker, { RPCS, VERSION, MAX_BODY } from '../relay/src/index.js';

const SUPA = 'https://abc.supabase.co';
const KEY = 'sb_publishable_TESTKEY_never_leak';
const SECRET = 'turnstile-secret-never-leak';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1In0.c2lnbmF0dXJl';
const USER = '11111111-2222-3333-4444-555555555555';

const realFetch = globalThis.fetch;
let calls;
let routes;

function json(status, body, headers = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json', ...headers },
  });
}

function sessionBody(extra = {}) {
  return {
    access_token: JWT, refresh_token: 'r3fr3sh', token_type: 'bearer', expires_in: 3600,
    expires_at: 1900000000, provider_token: 'leak', weak_password: null,
    user: { id: USER, is_anonymous: false, email: 'a@b.c', app_metadata: { provider: 'email' }, role: 'authenticated' },
    ...extra,
  };
}

beforeEach(() => {
  calls = [];
  routes = {
    turnstile: () => json(200, { success: true, hostname: 'village.example' }),
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const call = { url, init, headers: new Headers(init.headers) };
    calls.push(call);
    if (url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') return routes.turnstile(call);
    const handler = routes[new URL(url).pathname + new URL(url).search] ?? routes[new URL(url).pathname];
    if (!handler) throw new Error(`unexpected fetch ${url}`);
    return handler(call);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function env(extra = {}) {
  return {
    SUPABASE_URL: SUPA,
    SUPABASE_PUBLISHABLE_KEY: KEY,
    TURNSTILE_SECRET: SECRET,
    TURNSTILE_HOSTNAMES: 'village.example, localhost,127.0.0.1',
    ALLOWED_ORIGINS: 'https://village.example,https://www.village.example',
    ALLOW_NO_CAPTCHA: '0',
    AUTH_LIMIT: { limit: async () => ({ success: true }) },
    ...extra,
  };
}

function req(path, { method = 'POST', body, headers = {}, raw } = {}) {
  const init = { method, headers: { ...headers } };
  if (raw !== undefined) init.body = raw;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['content-type'] ??= 'application/json';
  }
  if (init.body !== undefined) init.duplex = 'half';
  return new Request(`https://relay.example${path}`, init);
}

async function call(request, e = env()) {
  const response = await worker.fetch(request, e);
  const text = await response.text();
  return { response, status: response.status, text, body: text ? JSON.parse(text) : undefined };
}

function assertNoLeak(result) {
  assert.ok(!result.text.includes(KEY), 'publishable key leaked');
  assert.ok(!result.text.includes(SECRET), 'turnstile secret leaked');
  for (const [, v] of result.response.headers) {
    assert.ok(!v.includes(KEY) && !v.includes(SECRET), 'secret leaked in a header');
  }
}

function assertSecurityHeaders(response) {
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('vary'), /Origin/);
}

// ---------------------------------------------------------------- health, routing

test('health', async () => {
  const r = await call(req('/v1/health', { method: 'GET' }), {});
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, version: VERSION });
  assert.match(r.response.headers.get('content-type'), /^application\/json/);
  assertSecurityHeaders(r.response);
});

test('unknown paths are 404 and wrong methods 405', async () => {
  let r = await call(req('/v1/nope', { method: 'GET' }));
  assert.deepEqual([r.status, r.body.code], [404, 'not_found']);
  r = await call(req('/v1/auth/magic', { body: {} }));
  assert.deepEqual([r.status, r.body.code], [404, 'not_found']);
  r = await call(req('/v1/health', { method: 'POST', body: {} }));
  assert.deepEqual([r.status, r.body.code], [405, 'method_not_allowed']);
  assert.match(r.response.headers.get('allow'), /GET/);
  r = await call(req('/v1/auth/guest', { method: 'GET' }));
  assert.deepEqual([r.status, r.body.code], [405, 'method_not_allowed']);
  r = await call(req('/v1/rpc/village_me', { method: 'PUT', body: {} }));
  assert.equal(r.status, 405);
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------- auth

test('guest sign-in verifies Turnstile then signs up anonymously', async () => {
  routes['/auth/v1/signup'] = () => json(200, sessionBody({ user: { id: USER, is_anonymous: true } }));
  const r = await call(req('/v1/auth/guest', { body: { captchaToken: 'tok' }, headers: { 'cf-connecting-ip': '203.0.113.9' } }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, {
    access_token: JWT, refresh_token: 'r3fr3sh', expires_at: 1900000000, user: { id: USER, is_anonymous: true },
  });
  assert.equal(calls.length, 2);
  const [verify, signup] = calls;
  const form = verify.init.body;
  assert.equal(form.get('secret'), SECRET);
  assert.equal(form.get('response'), 'tok');
  assert.equal(form.get('remoteip'), '203.0.113.9');
  assert.equal(signup.url, `${SUPA}/auth/v1/signup`);
  assert.equal(signup.headers.get('apikey'), KEY);
  assert.equal(signup.headers.get('authorization'), null);
  assert.equal(signup.headers.get('cf-connecting-ip'), null);
  assert.deepEqual(JSON.parse(signup.init.body), {});
  assertNoLeak(r);
  assertSecurityHeaders(r.response);
});

test('password sign-in', async () => {
  routes['/auth/v1/token?grant_type=password'] = () => json(200, sessionBody());
  const r = await call(req('/v1/auth/password', { body: { email: 'a@b.c', password: 'pw123456', captchaToken: 't' } }));
  assert.equal(r.status, 200);
  assert.equal(r.body.user.is_anonymous, false);
  assert.deepEqual(Object.keys(r.body).sort(), ['access_token', 'expires_at', 'refresh_token', 'user']);
  assert.deepEqual(Object.keys(r.body.user).sort(), ['id', 'is_anonymous']);
  assert.deepEqual(JSON.parse(calls[1].init.body), { email: 'a@b.c', password: 'pw123456' });
  assertNoLeak(r);
});

test('signup returns a session, or confirmation when email confirmation is pending', async () => {
  routes['/auth/v1/signup'] = () => json(200, sessionBody());
  let r = await call(req('/v1/auth/signup', { body: { email: 'a@b.c', password: 'pw123456', captchaToken: 't' } }));
  assert.equal(r.status, 200);
  assert.equal(r.body.access_token, JWT);
  assert.deepEqual(JSON.parse(calls[1].init.body), { email: 'a@b.c', password: 'pw123456' });

  routes['/auth/v1/signup'] = () => json(200, { id: USER, email: 'a@b.c', confirmation_sent_at: 'now', is_anonymous: false });
  r = await call(req('/v1/auth/signup', { body: { email: 'a@b.c', password: 'pw123456', captchaToken: 't' } }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { confirmation: true });
});

test('expires_at is derived from expires_in when missing', async () => {
  routes['/auth/v1/token?grant_type=refresh_token'] = () => json(200, sessionBody({ expires_at: undefined }));
  const before = Math.floor(Date.now() / 1000);
  const r = await call(req('/v1/auth/refresh', { body: { refresh_token: 'r3fr3sh' } }));
  assert.equal(r.status, 200);
  assert.ok(r.body.expires_at >= before + 3600 && r.body.expires_at <= before + 3602);
});

test('refresh skips captcha and forwards only the refresh token', async () => {
  routes['/auth/v1/token?grant_type=refresh_token'] = () => json(200, sessionBody());
  const r = await call(req('/v1/auth/refresh', { body: { refresh_token: 'r3fr3sh', extra: 'x' } }));
  assert.equal(r.status, 200);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body), { refresh_token: 'r3fr3sh' });
  const bad = await call(req('/v1/auth/refresh', { body: {} }));
  assert.deepEqual([bad.status, bad.body.code], [400, 'bad_request']);
});

test('logout forwards the bearer and returns 204', async () => {
  routes['/auth/v1/logout?scope=local'] = () => new Response(null, { status: 204 });
  let r = await call(req('/v1/auth/logout', { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
  assert.equal(r.status, 204);
  assert.equal(r.text, '');
  assert.equal(calls[0].url, `${SUPA}/auth/v1/logout?scope=local`);
  assert.equal(calls[0].headers.get('authorization'), `Bearer ${JWT}`);
  assert.equal(calls[0].headers.get('apikey'), KEY);
  assertSecurityHeaders(r.response);

  routes['/auth/v1/logout?scope=local'] = () => json(403, { code: 'session_not_found', msg: 'gone' });
  r = await call(req('/v1/auth/logout', { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
  assert.equal(r.status, 204);

  r = await call(req('/v1/auth/logout', { body: {} }));
  assert.deepEqual([r.status, r.body.code], [401, 'unauthorized']);
});

test('auth errors keep status and code; legacy error_code is understood', async () => {
  routes['/auth/v1/token?grant_type=password'] = () =>
    json(400, { code: 'invalid_credentials', msg: 'Invalid login credentials', error_id: 'abc' });
  let r = await call(req('/v1/auth/password', { body: { email: 'a@b.c', password: 'x', captchaToken: 't' } }));
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { code: 'invalid_credentials', message: 'Invalid login credentials' });

  routes['/auth/v1/signup'] = () => json(422, { code: 422, error_code: 'weak_password', msg: 'weak', weak_password: { reasons: ['length'] } });
  r = await call(req('/v1/auth/signup', { body: { email: 'a@b.c', password: 'x', captchaToken: 't' } }));
  assert.equal(r.status, 422);
  assert.deepEqual(r.body, { code: 'weak_password', message: 'weak' });

  routes['/auth/v1/signup'] = () => json(429, { msg: 'slow down' }, { 'retry-after': '30' });
  r = await call(req('/v1/auth/guest', { body: { captchaToken: 't' } }));
  assert.equal(r.status, 429);
  assert.equal(r.body.code, 'over_request_rate_limit');
  assert.equal(r.response.headers.get('retry-after'), '30');
});

test('auth body validation', async () => {
  for (const body of [{ email: 'a@b.c' }, { email: 1, password: 'x' }, { email: '', password: 'x' },
    { email: 'a@b.c', password: 'x'.repeat(2000) }, { email: 'a@b.c', password: 'x', captchaToken: 5 }]) {
    const r = await call(req('/v1/auth/password', { body }));
    assert.deepEqual([r.status, r.body.code], [400, 'bad_request'], JSON.stringify(body));
  }
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------- captcha

test('captcha required, failed, hostname mismatch', async () => {
  routes['/auth/v1/signup'] = () => json(200, sessionBody());
  let r = await call(req('/v1/auth/guest', { body: {} }));
  assert.deepEqual([r.status, r.body.code], [403, 'captcha_failed']);
  assert.equal(calls.length, 0);

  routes.turnstile = () => json(200, { success: false, 'error-codes': ['invalid-input-response'] });
  r = await call(req('/v1/auth/guest', { body: { captchaToken: 'bad' } }));
  assert.deepEqual([r.status, r.body.code], [403, 'captcha_failed']);
  assert.equal(calls.length, 1);

  routes.turnstile = () => json(200, { success: true, hostname: 'evil.example' });
  r = await call(req('/v1/auth/signup', { body: { email: 'a@b.c', password: 'p', captchaToken: 't' } }));
  assert.deepEqual([r.status, r.body.code], [403, 'captcha_failed']);

  routes.turnstile = () => json(200, { success: true, hostname: '127.0.0.1' });
  r = await call(req('/v1/auth/guest', { body: { captchaToken: 't' } }));
  assert.equal(r.status, 200);

  routes.turnstile = () => json(500, {});
  r = await call(req('/v1/auth/guest', { body: { captchaToken: 't' } }));
  assert.deepEqual([r.status, r.body.code], [502, 'upstream_error']);
});

test('no Turnstile secret: 503 unless ALLOW_NO_CAPTCHA=1', async () => {
  routes['/auth/v1/signup'] = () => json(200, sessionBody());
  let r = await call(req('/v1/auth/guest', { body: {} }), env({ TURNSTILE_SECRET: undefined }));
  assert.deepEqual([r.status, r.body.code], [503, 'not_configured']);
  r = await call(req('/v1/auth/guest', { body: {} }), env({ TURNSTILE_SECRET: undefined, ALLOW_NO_CAPTCHA: '1' }));
  assert.equal(r.status, 200);
  assert.ok(calls.every(c => !c.url.includes('turnstile')));
  // The secret, when set, always wins over ALLOW_NO_CAPTCHA.
  r = await call(req('/v1/auth/guest', { body: {} }), env({ ALLOW_NO_CAPTCHA: '1' }));
  assert.equal(r.status, 403);
  // A secret without hostnames is a configuration error.
  r = await call(req('/v1/auth/guest', { body: { captchaToken: 't' } }), env({ TURNSTILE_HOSTNAMES: '' }));
  assert.deepEqual([r.status, r.body.code], [503, 'not_configured']);
});

test('missing Supabase secrets give 503 not_configured', async () => {
  let r = await call(req('/v1/auth/guest', { body: { captchaToken: 't' } }), env({ SUPABASE_URL: undefined }));
  assert.deepEqual([r.status, r.body.code], [503, 'not_configured']);
  assert.equal(calls.length, 0, 'captcha token must not be spent');
  r = await call(req('/v1/rpc/village_me', { body: {}, headers: { authorization: `Bearer ${JWT}` } }),
    env({ SUPABASE_URL: 'http://insecure.example' }));
  assert.deepEqual([r.status, r.body.code], [503, 'not_configured']);
});

// ---------------------------------------------------------------- rpc

test('every allowlisted RPC is forwarded with apikey and the client bearer', async () => {
  assert.equal(RPCS.size, 15);
  for (const name of RPCS) {
    calls = [];
    routes[`/rest/v1/rpc/${name}`] = () => json(200, { name });
    const r = await call(req(`/v1/rpc/${name}`, {
      body: { p_x: 1 },
      headers: { authorization: `Bearer ${JWT}`, cookie: 'a=b', 'x-forwarded-for': '1.2.3.4', prefer: 'tx=rollback' },
    }));
    assert.equal(r.status, 200, name);
    assert.deepEqual(r.body, { name });
    const [up] = calls;
    assert.equal(up.url, `${SUPA}/rest/v1/rpc/${name}`);
    assert.equal(up.init.method, 'POST');
    assert.equal(up.headers.get('apikey'), KEY);
    assert.equal(up.headers.get('authorization'), `Bearer ${JWT}`);
    assert.equal(up.headers.get('content-type'), 'application/json');
    for (const h of ['cookie', 'x-forwarded-for', 'prefer']) assert.equal(up.headers.get(h), null);
    assert.deepEqual(JSON.parse(up.init.body), { p_x: 1 });
    assertNoLeak(r);
  }
});

test('RPCs outside the allowlist are 404 without contacting Supabase', async () => {
  for (const name of ['purge_guests', 'village_private.purge_guests', 'VILLAGE_ME', 'village_me2']) {
    const r = await call(req(`/v1/rpc/${encodeURIComponent(name)}`, { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
    assert.deepEqual([r.status, r.body.code], [404, 'not_found'], name);
  }
  assert.equal(calls.length, 0);
});

test('void RPCs and empty bodies map to 204; null results stay 200 null', async () => {
  routes['/rest/v1/rpc/village_say'] = () => new Response(null, { status: 204 });
  let r = await call(req('/v1/rpc/village_say', { body: { p_island: null, p_body: 'hi' }, headers: { authorization: `Bearer ${JWT}` } }));
  assert.equal(r.status, 204);
  assert.equal(r.text, '');

  routes['/rest/v1/rpc/village_leave'] = () => new Response('', { status: 200 });
  r = await call(req('/v1/rpc/village_leave', { raw: '', headers: { authorization: `Bearer ${JWT}`, 'content-type': 'application/json' } }));
  assert.equal(r.status, 204);
  assert.equal(calls.at(-1).init.body, '{}');

  routes['/rest/v1/rpc/village_me'] = () => new Response('null', { status: 200 });
  r = await call(req('/v1/rpc/village_me', { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
  assert.equal(r.status, 200);
  assert.equal(r.text, 'null');
});

test('RPC bearer is required and checked', async () => {
  for (const authorization of [undefined, 'Bearer', `Basic ${JWT}`, 'Bearer not-a-jwt', `Bearer ${KEY}`, `Bearer ${JWT} x`]) {
    const headers = authorization ? { authorization } : {};
    const r = await call(req('/v1/rpc/village_me', { body: {}, headers }));
    assert.deepEqual([r.status, r.body.code], [401, 'unauthorized'], String(authorization));
  }
  assert.equal(calls.length, 0);
});

test('upstream errors keep status and code; messages are sanitized', async () => {
  routes['/rest/v1/rpc/village_say'] = () => json(429, {
    code: 'PT429', message: 'Please wait before speaking again', details: 'secret detail', hint: 'secret hint',
  });
  let r = await call(req('/v1/rpc/village_say', { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
  assert.equal(r.status, 429);
  // RPC callers keep the code; database wording never reaches clients.
  assert.deepEqual(r.body, { code: 'PT429', message: 'Request failed.' });

  routes['/rest/v1/rpc/village_save'] = () => json(403, { code: 'PT403', message: '<script>x</script>\u0000\n' + 'y'.repeat(500) });
  r = await call(req('/v1/rpc/village_save', { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'PT403');
  assert.ok(!/[<>\u0000\n]/.test(r.body.message));
  assert.ok(r.body.message.length <= 200);
  assert.deepEqual(Object.keys(r.body).sort(), ['code', 'message']);

  routes['/rest/v1/rpc/village_town'] = () => json(500, { code: 'XX000', message: 'relation village_private.secret_table at line 3' });
  r = await call(req('/v1/rpc/village_town', { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
  assert.equal(r.status, 500);
  assert.equal(r.body.code, 'XX000');
  assert.ok(!r.body.message.includes('village_private'));

  routes['/rest/v1/rpc/village_me'] = () => json(401, { code: 'PGRST301', message: 'JWT expired' });
  r = await call(req('/v1/rpc/village_me', { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
  assert.deepEqual([r.status, r.body.code], [401, 'PGRST301']);

  routes['/rest/v1/rpc/village_list'] = () => new Response('<html>bad gateway</html>', { status: 520 });
  r = await call(req('/v1/rpc/village_list', { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
  assert.deepEqual(r.body, { code: 'upstream_error', message: 'Could not reach the village. Please try again.' });
  assert.equal(r.status, 502);

  routes['/rest/v1/rpc/village_sync'] = () => { throw new TypeError('network down'); };
  r = await call(req('/v1/rpc/village_sync', { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
  assert.deepEqual([r.status, r.body.code], [502, 'upstream_error']);

  routes['/rest/v1/rpc/village_sync'] = () => new Response('not json', { status: 200 });
  r = await call(req('/v1/rpc/village_sync', { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
  assert.deepEqual([r.status, r.body.code], [502, 'upstream_error']);
});

test('upstream calls carry a timeout signal', async () => {
  routes['/rest/v1/rpc/village_me'] = ({ init }) => {
    assert.ok(init.signal instanceof AbortSignal);
    return json(200, {});
  };
  const r = await call(req('/v1/rpc/village_me', { body: {}, headers: { authorization: `Bearer ${JWT}` } }));
  assert.equal(r.status, 200);
});

// ---------------------------------------------------------------- body checks

test('JSON-only bodies, 8 KiB cap', async () => {
  const auth = { authorization: `Bearer ${JWT}` };
  let r = await call(req('/v1/rpc/village_me', { raw: '{}', headers: { ...auth, 'content-type': 'text/plain' } }));
  assert.deepEqual([r.status, r.body.code], [415, 'unsupported_media_type']);
  r = await call(req('/v1/rpc/village_me', { raw: '{}', headers: auth }));
  assert.equal(r.status, 415);
  r = await call(req('/v1/rpc/village_me', { raw: '{nope', headers: { ...auth, 'content-type': 'application/json' } }));
  assert.deepEqual([r.status, r.body.code], [400, 'bad_request']);
  r = await call(req('/v1/rpc/village_me', { raw: '[1]', headers: { ...auth, 'content-type': 'application/json; charset=utf-8' } }));
  assert.deepEqual([r.status, r.body.code], [400, 'bad_request']);

  const big = JSON.stringify({ p_body: 'x'.repeat(MAX_BODY) });
  r = await call(req('/v1/rpc/village_say', { raw: big, headers: { ...auth, 'content-type': 'application/json' } }));
  assert.deepEqual([r.status, r.body.code], [413, 'payload_too_large']);

  // A body larger than its declared length (or streamed without one) is caught while reading.
  const stream = new ReadableStream({
    start(c) {
      for (let i = 0; i < 10; i++) c.enqueue(new TextEncoder().encode('x'.repeat(1024)));
      c.close();
    },
  });
  r = await call(new Request('https://relay.example/v1/rpc/village_say', {
    method: 'POST', body: stream, duplex: 'half', headers: { ...auth, 'content-type': 'application/json' },
  }));
  assert.deepEqual([r.status, r.body.code], [413, 'payload_too_large']);

  r = await call(req('/v1/rpc/village_say', { raw: '{}', headers: { ...auth, 'content-type': 'application/json', 'content-length': '99999' } }));
  assert.equal(r.status, 413);
  assert.equal(calls.length, 0);

  routes['/rest/v1/rpc/village_say'] = () => new Response(null, { status: 204 });
  const ok = JSON.stringify({ p_body: 'x'.repeat(MAX_BODY - 20) });
  r = await call(req('/v1/rpc/village_say', { raw: ok, headers: { ...auth, 'content-type': 'application/json' } }));
  assert.equal(r.status, 204);
});

// ---------------------------------------------------------------- cors

test('CORS: allowed origin, disallowed origin, no origin, preflight', async () => {
  let r = await call(req('/v1/health', { method: 'GET', headers: { origin: 'https://village.example' } }));
  assert.equal(r.status, 200);
  assert.equal(r.response.headers.get('access-control-allow-origin'), 'https://village.example');
  assert.match(r.response.headers.get('vary'), /Origin/);
  assert.equal(r.response.headers.get('access-control-allow-credentials'), null);

  for (const origin of ['https://evil.example', 'https://village.example.evil.com', 'http://village.example', 'null']) {
    r = await call(req('/v1/auth/guest', { body: { captchaToken: 't' }, headers: { origin } }));
    assert.deepEqual([r.status, r.body.code], [403, 'forbidden_origin'], origin);
    assert.equal(r.response.headers.get('access-control-allow-origin'), null);
  }
  assert.equal(calls.length, 0);

  r = await call(req('/v1/health', { method: 'GET' }));
  assert.equal(r.status, 200);
  assert.equal(r.response.headers.get('access-control-allow-origin'), null);

  r = await call(req('/v1/rpc/village_sync', {
    method: 'OPTIONS',
    headers: { origin: 'https://www.village.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' },
  }));
  assert.equal(r.status, 204);
  assert.equal(r.response.headers.get('access-control-allow-origin'), 'https://www.village.example');
  assert.match(r.response.headers.get('access-control-allow-methods'), /POST/);
  assert.equal(r.response.headers.get('access-control-allow-headers'), 'authorization, content-type');
  assert.equal(r.response.headers.get('access-control-max-age'), '86400');
  assert.match(r.response.headers.get('vary'), /Origin/);

  r = await call(req('/v1/rpc/village_sync', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }));
  assert.equal(r.status, 403);

  // Errors to an allowed origin are still readable by the page.
  r = await call(req('/v1/rpc/village_me', { body: {}, headers: { origin: 'https://village.example' } }));
  assert.equal(r.status, 401);
  assert.equal(r.response.headers.get('access-control-allow-origin'), 'https://village.example');
});

// ---------------------------------------------------------------- rate limits

test('rate limit bindings: 429 with retry-after, keyed by client IP, skipped when missing', async () => {
  const keys = [];
  const deny = { limit: async ({ key }) => { keys.push(key); return { success: false }; } };
  const allow = { limit: async ({ key }) => { keys.push(key); return { success: true }; } };
  let r = await call(req('/v1/auth/guest', { body: { captchaToken: 't' }, headers: { 'cf-connecting-ip': '198.51.100.7' } }),
    env({ AUTH_LIMIT: deny, RPC_LIMIT: allow }));
  assert.deepEqual([r.status, r.body.code], [429, 'rate_limited']);
  assert.equal(r.response.headers.get('retry-after'), '60');
  assert.deepEqual(keys, ['198.51.100.7']);
  assert.equal(calls.length, 0);

  r = await call(req('/v1/rpc/village_sync', { body: {}, headers: { authorization: `Bearer ${JWT}` } }),
    env({ AUTH_LIMIT: allow, RPC_LIMIT: deny }));
  assert.deepEqual([r.status, r.body.code], [429, 'rate_limited']);

  routes['/rest/v1/rpc/village_sync'] = () => json(200, {});
  r = await call(req('/v1/rpc/village_sync', { body: {}, headers: { authorization: `Bearer ${JWT}` } }),
    env({ AUTH_LIMIT: deny, RPC_LIMIT: allow }));
  assert.equal(r.status, 200);

  // No bindings (plain dev) and a throwing binding both fail open.
  r = await call(req('/v1/rpc/village_sync', { body: {}, headers: { authorization: `Bearer ${JWT}` } }), env());
  assert.equal(r.status, 200);
  const broken = { limit: async () => { throw new Error('boom'); } };
  r = await call(req('/v1/rpc/village_sync', { body: {}, headers: { authorization: `Bearer ${JWT}` } }), env({ RPC_LIMIT: broken }));
  assert.equal(r.status, 200);

  // Health is never limited.
  r = await call(req('/v1/health', { method: 'GET' }), env({ AUTH_LIMIT: deny, RPC_LIMIT: deny }));
  assert.equal(r.status, 200);
});

test('no cookies are set and secrets never appear in any response', async () => {
  routes['/auth/v1/signup'] = () => json(400, { code: 'anonymous_provider_disabled', msg: `apikey ${KEY} rejected` });
  const r = await call(req('/v1/auth/guest', { body: { captchaToken: 't' } }));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'anonymous_provider_disabled');
  assert.equal(r.response.headers.get('set-cookie'), null);
  // The upstream message echoed the key; the relay must not pass it through.
  assertNoLeak(r);
});

test('IPv6 clients share one rate-limit bucket per /64', async () => {
  const keys = [];
  const allow = { limit: async ({ key }) => { keys.push(key); return { success: true }; } };
  routes['/rest/v1/rpc/village_sync'] = () => json(200, {});
  for (const ip of ['2001:db8:0:1::1', '2001:0db8:0000:0001:ffff::2', '2001:db8::1', '203.0.113.5']) {
    await call(req('/v1/rpc/village_sync', { body: {}, headers: { authorization: `Bearer ${JWT}`, 'cf-connecting-ip': ip } }), env({ RPC_LIMIT: allow }));
  }
  assert.deepEqual(keys, ['2001:db8:0:1::/64', '2001:db8:0:1::/64', '2001:db8:0:0::/64', '203.0.113.5']);
});

test('auth fails closed without a working rate limiter, unless the relay is in dev mode', async () => {
  const broken = { limit: async () => { throw new Error('boom'); } };
  for (const AUTH_LIMIT of [undefined, broken]) {
    const r = await call(req('/v1/auth/guest', { body: { captchaToken: 't' } }), env({ AUTH_LIMIT }));
    assert.deepEqual([r.status, r.body.code], [503, 'not_configured']);
  }
  assert.equal(calls.length, 0);
  routes['/auth/v1/signup'] = () => json(200, sessionBody());
  const r = await call(req('/v1/auth/guest', { body: {} }), env({ AUTH_LIMIT: undefined, TURNSTILE_SECRET: undefined, ALLOW_NO_CAPTCHA: '1' }));
  assert.equal(r.status, 200);
});
