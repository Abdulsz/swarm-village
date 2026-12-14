// The local server's /relay proxy: the page's only path to multiplayer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function freePort() {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  return port;
}

// A stub relay that records what reaches it.
async function stubRelay(t) {
  const seen = [];
  const relay = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (req.url === '/v1/health') return res.end('{"ok":true,"version":"test"}');
      if (req.url === '/v1/auth/logout') { res.writeHead(204); return res.end(); }
      if (req.url === '/v1/rpc/village_list') {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '7', 'set-cookie': 'a=b', 'x-extra': 'no' });
        return res.end('{"code":"rate_limited","message":"slow down"}');
      }
      res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'session=x' });
      res.end(JSON.stringify({ echo: body }));
    });
  });
  await new Promise((r) => relay.listen(0, '127.0.0.1', r));
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  return { seen, url: `http://127.0.0.1:${relay.address().port}` };
}

async function startServer(t, env) {
  const port = await freePort();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-relay-proxy-'));
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], {
    env: { ...process.env, SWARM_VILLAGE_PORT: String(port), SWARM_VILLAGE_HOME: home,
      SWARM_RELAY_URL: '', SWARM_SUPABASE_URL: '', SWARM_SUPABASE_PUBLISHABLE_KEY: '', SWARM_CAPTCHA_SITE_KEY: '', ...env },
    stdio: 'ignore',
  });
  t.after(() => { child.kill(); fs.rmSync(home, { recursive: true, force: true }); });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return port;
}

// Raw requests, so the test controls every header (fetch adds its own).
function request(port, method, pathname, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname,
      headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const page = (port, extra = {}) => ({
  'content-type': 'application/json', 'sec-fetch-site': 'same-origin', origin: `http://127.0.0.1:${port}`, ...extra,
});

test('the proxy forwards allowlisted calls with only content-type and authorization', async (t) => {
  const relay = await stubRelay(t);
  const port = await startServer(t, { SWARM_RELAY_URL: relay.url });
  const config = await request(port, 'GET', '/config.json');
  // relayId is a one-way hash of the relay origin, so saved sessions are tied to this relay.
  const crypto = await import('node:crypto');
  assert.deepEqual(config.json, { mode: 'local', relay: '/relay', relayId: crypto.createHash('sha256').update(relay.url).digest('hex').slice(0, 16) });
  assert.doesNotMatch(config.text, /127\.0\.0\.1|supabase|key/i, 'the page never learns the relay address');
  assert.doesNotMatch(config.headers['content-security-policy'], /connect-src[^;]*(https?:)/);

  const body = JSON.stringify({ p_island: null, p_x: 1, p_y: 2 });
  const reply = await request(port, 'POST', '/relay/v1/rpc/village_sync', {
    headers: page(port, { authorization: 'Bearer abc.def.ghi', cookie: 'secret=1', 'x-forwarded-for': '1.2.3.4',
      'user-agent': 'browser', referer: 'http://127.0.0.1/' }),
    body,
  });
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.json, { echo: body });
  assert.equal(reply.headers['set-cookie'], undefined);
  const [forwarded] = relay.seen;
  assert.equal(forwarded.method, 'POST');
  assert.equal(forwarded.url, '/v1/rpc/village_sync');
  assert.equal(forwarded.body, body);
  assert.deepEqual(Object.keys(forwarded.headers).sort(), ['authorization', 'connection', 'content-length', 'content-type', 'host']);
  assert.equal(forwarded.headers.authorization, 'Bearer abc.def.ghi');

  // Auth endpoints, 204 replies, and status, body and retry-after passed back.
  assert.equal((await request(port, 'POST', '/relay/v1/auth/guest', { headers: page(port), body: '{}' })).status, 200);
  assert.equal(relay.seen.at(-1).headers.authorization, undefined);
  assert.equal((await request(port, 'POST', '/relay/v1/auth/logout', { headers: page(port, { authorization: 'Bearer t' }), body: '{}' })).status, 204);
  const limited = await request(port, 'POST', '/relay/v1/rpc/village_list', { headers: page(port, { authorization: 'Bearer t' }), body: '{}' });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['retry-after'], '7');
  assert.equal(limited.headers['x-extra'], undefined);
  assert.equal(limited.json.code, 'rate_limited');
  const health = await request(port, 'GET', '/relay/v1/health');
  assert.deepEqual(health.json, { ok: true, version: 'test' });
});

test('the proxy refuses unknown endpoints, cross-site posts, large bodies and non-JSON', async (t) => {
  const relay = await stubRelay(t);
  const port = await startServer(t, { SWARM_RELAY_URL: relay.url });
  const post = (p, headers = page(port), body = '{}') => request(port, 'POST', p, { headers, body });
  for (const p of ['/relay/v1/rpc/village_private_purge', '/relay/v1/rpc/purge_guests', '/relay/v1/auth/admin',
    '/relay/v1/rpc/village_me/x', '/relay/v2/rpc/village_me', '/relay/v1/rpc/', '/relay']) {
    const r = await post(p);
    assert.equal(r.status, 404, p);
    assert.equal(r.json.code, 'not_found');
  }
  assert.equal((await request(port, 'GET', '/relay/v1/rpc/village_me')).status, 405);
  assert.equal((await post('/relay/v1/health')).status, 405);
  for (const site of [undefined, 'cross-site', 'same-site', 'none']) {
    const headers = page(port, { 'sec-fetch-site': site });
    if (!site) delete headers['sec-fetch-site'];
    const r = await post('/relay/v1/rpc/village_me', headers);
    assert.equal(r.status, 403, String(site));
  }
  // trusted() still runs first: a foreign Origin or Host never reaches the proxy.
  assert.equal((await post('/relay/v1/rpc/village_me', page(port, { origin: 'https://evil.example' }))).status, 403);
  assert.equal((await post('/relay/v1/rpc/village_me', page(port, { host: 'evil.example' }))).status, 403);
  assert.equal((await post('/relay/v1/rpc/village_me', page(port, { 'content-type': 'text/plain' }))).status, 415);
  const big = await post('/relay/v1/rpc/village_save', page(port), JSON.stringify({ p_name: 'x'.repeat(9000) }));
  assert.equal(big.status, 413);
  assert.equal(big.json.code, 'payload_too_large');
  assert.equal((await post('/relay/v1/rpc/village_me', page(port), '[1]')).status, 400);
  assert.equal((await post('/relay/v1/rpc/village_me', page(port), 'nope')).status, 400);
  assert.equal(relay.seen.length, 0, 'nothing refused reached the relay');
});

test('without a relay the proxy answers not_configured and the page stays solo', async (t) => {
  const port = await startServer(t, { SWARM_RELAY_URL: 'off' });
  const config = await request(port, 'GET', '/config.json');
  assert.deepEqual(config.json, { mode: 'local' });
  const r = await request(port, 'POST', '/relay/v1/auth/guest', { headers: page(port), body: '{}' });
  assert.equal(r.status, 503);
  assert.equal(r.json.code, 'not_configured');
  assert.equal((await request(port, 'GET', '/vendor/supabase.js')).status, 404);
});

test('an unreachable relay is an upstream_error', async (t) => {
  const port = await startServer(t, { SWARM_RELAY_URL: `http://127.0.0.1:${await freePort()}` });
  const r = await request(port, 'POST', '/relay/v1/rpc/village_me', { headers: page(port, { authorization: 'Bearer t' }), body: '{}' });
  assert.equal(r.status, 502);
  assert.deepEqual(Object.keys(r.json), ['code', 'message']);
  assert.equal(r.json.code, 'upstream_error');
});
