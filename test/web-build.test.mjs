import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildWeb } from '../tools/build-web.mjs';
import { webContentPolicy, captchaSiteKey, publicSiteUrl, contentPolicy } from '../server/multiplayer-config.mjs';

const url = 'https://abcdefghijklmnopqrst.supabase.co';
const key = 'sb_publishable_' + 'x'.repeat(24);
const captcha = '0x4AAAAAAAB' + 'c'.repeat(12);
const env = (extra = {}) => ({ SWARM_SUPABASE_URL: url, SWARM_SUPABASE_PUBLISHABLE_KEY: key, ...extra });
const missing = join(tmpdir(), 'village-no-such-client.json');

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'village-web-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the public site policy only reaches Supabase and never a local village', () => {
  const csp = webContentPolicy({ url });
  const directive = name => csp.split('; ').find(s => s.startsWith(name + ' '));
  assert.equal(directive('connect-src'), `connect-src 'self' data: ${url}`);
  assert.doesNotMatch(csp, /ws:|wss:|localhost|127\.0\.0\.1|\[::1\]|\*/);
  for (const d of ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-src 'none'"]) assert.ok(csp.includes(d), d);
  assert.doesNotMatch(csp, /challenges\.cloudflare\.com/);
  // Turnstile is allowed only when a site key is configured.
  const withCaptcha = webContentPolicy({ url, captchaSiteKey: captcha });
  assert.match(withCaptcha, /script-src 'self' 'unsafe-eval' https:\/\/challenges\.cloudflare\.com/);
  assert.match(withCaptcha, /frame-src https:\/\/challenges\.cloudflare\.com/);
  assert.doesNotMatch(withCaptcha, new RegExp(captcha));
  assert.throws(() => webContentPolicy(null));
  // The local policy is unchanged unless a captcha key is configured.
  assert.doesNotMatch(contentPolicy(4747, { url, key }), /cloudflare|frame-src/);
});

test('captcha site keys and public URLs are validated', () => {
  assert.equal(captchaSiteKey({}), null);
  assert.equal(captchaSiteKey({ SWARM_CAPTCHA_SITE_KEY: captcha }), captcha);
  assert.equal(captchaSiteKey({ SWARM_CAPTCHA_SITE_KEY: '1x00000000000000000000AA' }), '1x00000000000000000000AA');
  for (const bad of ['0x123', 'sb_secret_' + 'x'.repeat(30), captcha + '"; script-src *', '9x' + 'a'.repeat(22)]) {
    assert.throws(() => captchaSiteKey({ SWARM_CAPTCHA_SITE_KEY: bad }));
  }
  assert.equal(publicSiteUrl({}), null);
  assert.equal(publicSiteUrl({ SWARM_PUBLIC_URL: 'https://harbor.example.com/some/path?x=1' }), 'https://harbor.example.com');
  for (const bad of ['http://harbor.example.com', 'https://user:pw@harbor.example.com', 'javascript:alert(1)', 'harbor.example.com']) {
    assert.throws(() => publicSiteUrl({ SWARM_PUBLIC_URL: bad }));
  }
});

test('build writes a static site with only public settings', t => {
  const out = join(scratch(t), 'site');
  const { config } = buildWeb({ out, env: env({ SWARM_CAPTCHA_SITE_KEY: captcha }), clientFile: missing });
  const written = JSON.parse(readFileSync(join(out, 'config.json'), 'utf8'));
  assert.deepEqual(written, { mode: 'web', url, key, captchaSiteKey: captcha });
  assert.deepEqual(written, config);
  for (const f of ['index.html', 'js/main.js', 'js/runtime.js', 'assets/manifest.json', 'vendor/pixi.mjs', 'vendor/supabase.js']) {
    assert.ok(existsSync(join(out, f)), f);
  }
  const headers = readFileSync(join(out, '_headers'), 'utf8');
  assert.match(headers, /^\/\*\n {2}Content-Security-Policy: /);
  for (const h of ['Strict-Transport-Security: max-age=', 'Referrer-Policy: no-referrer', 'X-Content-Type-Options: nosniff',
    'Permissions-Policy: camera=(), microphone=(), geolocation=()', 'Cross-Origin-Opener-Policy: same-origin']) assert.ok(headers.includes(h), h);
  assert.doesNotMatch(headers, /ws:|localhost|127\.0\.0\.1/);
  // Without a captcha key, nothing about Turnstile is shipped.
  buildWeb({ out, env: env(), clientFile: missing });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(out, 'config.json'), 'utf8'))), ['mode', 'url', 'key']);
  assert.doesNotMatch(readFileSync(join(out, '_headers'), 'utf8'), /cloudflare/);
});

test('build reads the ignored client file but never extra fields from it', t => {
  const dir = scratch(t);
  const clientFile = join(dir, 'village-client.json');
  writeFileSync(clientFile, JSON.stringify({ url, key, secret: 'sb_secret_' + 'x'.repeat(30) }));
  const out = join(dir, 'site');
  buildWeb({ out, env: {}, clientFile });
  const text = readFileSync(join(out, 'config.json'), 'utf8');
  assert.deepEqual(JSON.parse(text), { mode: 'web', url, key });
  assert.doesNotMatch(text, /secret/);
});

test('build refuses secret keys, bad settings and unsafe output folders', t => {
  const out = join(scratch(t), 'site');
  for (const bad of [
    env({ SWARM_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_' + 'x'.repeat(30) }),
    env({ SWARM_SUPABASE_PUBLISHABLE_KEY: 'eyJhbGciOiJIUzI1NiJ9.e30.sig' }),
    env({ SWARM_SUPABASE_URL: 'http://localhost:54321' }),
    { SWARM_SUPABASE_URL: url },
    env({ SWARM_CAPTCHA_SITE_KEY: 'not-a-key' }),
  ]) assert.throws(() => buildWeb({ out, env: bad, clientFile: missing }));
  assert.equal(existsSync(out), false);
  assert.throws(() => buildWeb({ out: join(process.cwd(), 'public'), env: env(), clientFile: missing }), /Refusing/);
  assert.throws(() => buildWeb({ out: process.cwd(), env: env(), clientFile: missing }), /Refusing/);
});

test('vercel.json carries the same headers and is never silently stale on Vercel', t => {
  const dir = scratch(t);
  const vercelFile = join(dir, 'vercel.json');
  buildWeb({ out: join(dir, 'site'), env: env(), clientFile: missing, vercelFile });
  const vercel = JSON.parse(readFileSync(vercelFile, 'utf8'));
  assert.equal(vercel.outputDirectory, 'dist-web');
  assert.equal(vercel.buildCommand, 'npm run build:web');
  const csp = vercel.headers[0].headers.find(h => h.key === 'Content-Security-Policy').value;
  assert.equal(csp, webContentPolicy({ url }));
  // Up to date: fine on Vercel. Different settings on Vercel: fail loudly.
  buildWeb({ out: join(dir, 'site'), env: env({ VERCEL: '1' }), clientFile: missing, vercelFile });
  assert.throws(() => buildWeb({ out: join(dir, 'site'), env: env({ VERCEL: '1', SWARM_CAPTCHA_SITE_KEY: captcha }), clientFile: missing, vercelFile }), /out of date/);
});
