import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildWeb } from '../tools/build-web.mjs';
import { webContentPolicy, captchaSiteKey, publicSiteUrl, contentPolicy, relayUrl, legacySupabaseNotice, DEFAULT_RELAY_URL, DEFAULT_CAPTCHA_SITE_KEY, DEFAULT_PUBLIC_URL }
  from '../server/multiplayer-config.mjs';

const relay = 'https://relay.example.com';
const captcha = '0x4AAAAAAAB' + 'c'.repeat(12);
const env = (extra = {}) => ({ SWARM_RELAY_URL: relay, ...extra });

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'village-web-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the public site policy only reaches the relay and never a local village', () => {
  const csp = webContentPolicy({ relay });
  const directive = name => csp.split('; ').find(s => s.startsWith(name + ' '));
  assert.equal(directive('connect-src'), `connect-src 'self' data: ${relay}`);
  assert.doesNotMatch(csp, /ws:|wss:|localhost|127\.0\.0\.1|\[::1\]|\*|supabase/);
  for (const d of ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-src 'none'"]) assert.ok(csp.includes(d), d);
  assert.doesNotMatch(csp, /challenges\.cloudflare\.com/);
  // Turnstile is allowed only when a site key is configured, and never as a connect-src.
  const withCaptcha = webContentPolicy({ relay, captchaSiteKey: captcha });
  assert.match(withCaptcha, /script-src 'self' 'unsafe-eval' https:\/\/challenges\.cloudflare\.com/);
  assert.match(withCaptcha, /frame-src https:\/\/challenges\.cloudflare\.com/);
  assert.match(withCaptcha, new RegExp(`connect-src 'self' data: ${relay};`));
  assert.doesNotMatch(withCaptcha, new RegExp(captcha));
  assert.throws(() => webContentPolicy(null));
  assert.throws(() => webContentPolicy({ relay: 'http://relay.example.com' }));
});

test('the local page policy allows no remote origin at all', () => {
  for (const config of [null, { relay: '/relay' }, { relay: '/relay', captchaSiteKey: captcha }]) {
    const connect = contentPolicy(4747, config).split('; ').find(s => s.startsWith('connect-src'));
    assert.equal(connect, "connect-src 'self' data: ws://127.0.0.1:4747 ws://localhost:4747");
  }
  assert.doesNotMatch(contentPolicy(4747, { relay: '/relay' }), /cloudflare|frame-src|https:\/\/(?!fonts)/);
  assert.match(contentPolicy(4747, { captchaSiteKey: captcha }), /frame-src https:\/\/challenges\.cloudflare\.com/);
});

test('relay, captcha and public URLs are validated', () => {
  assert.equal(relayUrl({}), DEFAULT_RELAY_URL);
  assert.equal(relayUrl({ SWARM_RELAY_URL: relay }), relay);
  assert.equal(relayUrl({ SWARM_RELAY_URL: relay + '/' }), relay);
  for (const bad of ['http://relay.example.com', relay + '/v1', relay + '?x=1', 'https://user:pw@relay.example.com',
    'relay.example.com', 'javascript:alert(1)', relay + ' ', 'http://127.0.0.1:8787']) {
    assert.throws(() => relayUrl({ SWARM_RELAY_URL: bad }), /SWARM_RELAY_URL/, bad);
  }
  // A relay on this machine is allowed only for the local server.
  assert.equal(relayUrl({ SWARM_RELAY_URL: 'http://127.0.0.1:8787' }, { allowLoopback: true }), 'http://127.0.0.1:8787');
  assert.throws(() => relayUrl({ SWARM_RELAY_URL: 'http://192.168.1.2:8787' }, { allowLoopback: true }));
  assert.equal(legacySupabaseNotice({}), null);
  assert.match(legacySupabaseNotice({ SWARM_SUPABASE_URL: 'https://x.supabase.co' }), /no longer used.*SWARM_RELAY_URL/);

  // The shared harbor's site key applies only with the default relay.
  assert.equal(captchaSiteKey({}), DEFAULT_CAPTCHA_SITE_KEY);
  assert.equal(captchaSiteKey({ SWARM_RELAY_URL: relay }), null);
  assert.equal(relayUrl({ SWARM_RELAY_URL: 'off' }), null);
  assert.equal(captchaSiteKey({ SWARM_CAPTCHA_SITE_KEY: captcha }), captcha);
  assert.equal(captchaSiteKey({ SWARM_CAPTCHA_SITE_KEY: '1x00000000000000000000AA' }), '1x00000000000000000000AA');
  for (const bad of ['0x123', 'sb_secret_' + 'x'.repeat(30), captcha + '"; script-src *', '9x' + 'a'.repeat(22)]) {
    assert.throws(() => captchaSiteKey({ SWARM_CAPTCHA_SITE_KEY: bad }));
  }
  assert.equal(publicSiteUrl({}), DEFAULT_PUBLIC_URL);
  assert.equal(publicSiteUrl({ SWARM_RELAY_URL: relay }), null);
  assert.equal(publicSiteUrl({ SWARM_PUBLIC_URL: 'https://harbor.example.com/some/path?x=1' }), 'https://harbor.example.com');
  for (const bad of ['http://harbor.example.com', 'https://user:pw@harbor.example.com', 'javascript:alert(1)', 'harbor.example.com']) {
    assert.throws(() => publicSiteUrl({ SWARM_PUBLIC_URL: bad }));
  }
});

test('build writes a static site with only public settings and no Supabase client', t => {
  const out = join(scratch(t), 'site');
  const { config } = buildWeb({ out, env: env({ SWARM_CAPTCHA_SITE_KEY: captcha }) });
  const written = JSON.parse(readFileSync(join(out, 'config.json'), 'utf8'));
  assert.deepEqual(written, { mode: 'web', relay, captchaSiteKey: captcha });
  assert.deepEqual(written, config);
  for (const f of ['index.html', 'js/main.js', 'js/runtime.js', 'js/multiplayer.js', 'assets/manifest.json', 'vendor/pixi.mjs']) {
    assert.ok(existsSync(join(out, f)), f);
  }
  assert.deepEqual(readdirSync(join(out, 'vendor')), ['pixi.mjs']);
  assert.doesNotMatch(readFileSync(join(out, 'index.html'), 'utf8'), /supabase/i);
  const headers = readFileSync(join(out, '_headers'), 'utf8');
  assert.match(headers, /^\/\*\n {2}Content-Security-Policy: /);
  for (const h of ['Strict-Transport-Security: max-age=', 'Referrer-Policy: no-referrer', 'X-Content-Type-Options: nosniff',
    'Permissions-Policy: camera=(), microphone=(), geolocation=()', 'Cross-Origin-Opener-Policy: same-origin']) assert.ok(headers.includes(h), h);
  assert.doesNotMatch(headers, /ws:|localhost|127\.0\.0\.1|supabase/);
  // Without a captcha key, nothing about Turnstile is shipped.
  buildWeb({ out, env: env() });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(out, 'config.json'), 'utf8'))), ['mode', 'relay']);
  assert.doesNotMatch(readFileSync(join(out, '_headers'), 'utf8'), /cloudflare/);
});

test('build refuses missing or bad settings, old Supabase settings alone, and unsafe output folders', t => {
  const out = join(scratch(t), 'site');
  for (const bad of [
    { SWARM_RELAY_URL: 'off' },
    { SWARM_RELAY_URL: 'off', SWARM_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co', SWARM_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_' + 'x'.repeat(24) },
    env({ SWARM_RELAY_URL: 'http://localhost:8787' }),
    env({ SWARM_RELAY_URL: relay + '/path' }),
    env({ SWARM_CAPTCHA_SITE_KEY: 'not-a-key' }),
  ]) assert.throws(() => buildWeb({ out, env: bad }));
  assert.throws(() => buildWeb({ out, env: { SWARM_RELAY_URL: 'off', SWARM_SUPABASE_URL: 'https://x.supabase.co' } }), /no longer used/);
  assert.equal(existsSync(out), false);
  // With a relay set, old settings are only a notice and never shipped.
  const { notice } = buildWeb({ out, env: env({ SWARM_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_' + 'x'.repeat(24) }) });
  assert.match(notice, /no longer used/);
  assert.doesNotMatch(readFileSync(join(out, 'config.json'), 'utf8'), /sb_publishable|supabase/);
  assert.throws(() => buildWeb({ out: join(process.cwd(), 'public'), env: env() }), /Refusing/);
  assert.throws(() => buildWeb({ out: process.cwd(), env: env() }), /Refusing/);
});

test('vercel.json carries the same headers and is never silently stale on Vercel', t => {
  const dir = scratch(t);
  const vercelFile = join(dir, 'vercel.json');
  buildWeb({ out: join(dir, 'site'), env: env(), vercelFile });
  const text = readFileSync(vercelFile, 'utf8');
  assert.doesNotMatch(text, /supabase/);
  const vercel = JSON.parse(text);
  assert.equal(vercel.outputDirectory, 'dist-web');
  assert.equal(vercel.buildCommand, 'npm run build:web');
  const csp = vercel.headers[0].headers.find(h => h.key === 'Content-Security-Policy').value;
  assert.equal(csp, webContentPolicy({ relay }));
  // Up to date: fine on Vercel. Different settings on Vercel: fail loudly.
  buildWeb({ out: join(dir, 'site'), env: env({ VERCEL: '1' }), vercelFile });
  assert.throws(() => buildWeb({ out: join(dir, 'site'), env: env({ VERCEL: '1', SWARM_CAPTCHA_SITE_KEY: captcha }), vercelFile }), /out of date/);
});

test('the committed vercel.json names no Supabase origin', () => {
  assert.doesNotMatch(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'), /supabase/i);
});
