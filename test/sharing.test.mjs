import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { multiplayerConfig, contentPolicy } from '../server/multiplayer-config.mjs';

globalThis.matchMedia = () => ({ matches: false });
const { construction } = await import('../public/js/sharing.js');
delete globalThis.matchMedia;

const url = 'https://abcdefghijklmnopqrst.supabase.co';
const key = 'sb_publishable_' + 'x'.repeat(24);

test('browser settings are opt-in and restricted to a publishable key and one project', t => {
  const dir = mkdtempSync(join(tmpdir(), 'village-public-config-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'config.json');
  assert.equal(multiplayerConfig(path, {}), null);
  writeFileSync(path, 'bad json');
  assert.equal(multiplayerConfig(path, {}), null);
  writeFileSync(path, '\uFEFF' + JSON.stringify({ url, key, private: 'never send' }));
  assert.deepEqual(multiplayerConfig(path, {}), { url, key });
  // A partial or invalid environment override must not select a fallback project.
  const config = (u, k) => multiplayerConfig(path, { SWARM_SUPABASE_URL: u, SWARM_SUPABASE_PUBLISHABLE_KEY: k });
  for (const invalid of [undefined, '', key + ' extra', 'sb_secret_' + 'x'.repeat(30), 'eyJ.fake.jwt']) {
    assert.equal(config(url, invalid), null);
  }
  for (const invalid of [undefined, url + '.example.org', url + '/rest', url.replace('https:', 'http:'), url + '; *']) {
    assert.equal(config(invalid, key), null);
  }
  assert.deepEqual(config(url, key), { url, key });
  const directive = profile => contentPolicy(4760, profile).split('; ').find(s => s.startsWith('connect-src'));
  assert.equal(directive({ url, key }), directive(null) + ' ' + url);
  assert.doesNotMatch(directive(null), /https:|supabase|\*/);
  assert.doesNotMatch(contentPolicy(4760, { url, key }), /sb_publishable_/);
});

test('construction is pinned to an explicit session and never includes agent text or identifiers', () => {
  const agent = { avatar: 'ranger', sessionId: 'A', name: 'secret', description: 'secret', prompt: 'secret',
    logs: ['secret'], cwd: 'secret', toolCount: 20, status: 'working' };
  const ctx = { currentSession: 'A', views: new Map([
    [1, { agent }], [2, { agent: { ...agent, sessionId: 'B' } }],
    [3, { agent: { ...agent, avatar: '__proto__' } }],
  ]) };
  assert.deepEqual(construction(ctx, null), []);
  assert.deepEqual(construction(ctx, 'B'), []);
  assert.deepEqual(construction(ctx, 'A'), [{ guild: 'lodge', progress: 60 }]);
  agent.status = 'done';
  assert.deepEqual(construction(ctx, 'A'), [{ guild: 'lodge', progress: 100 }]);
  ctx.currentSession = 'B';
  assert.deepEqual(construction(ctx, 'A'), []);
  ctx.currentSession = 'A';
  for (let i = 4; i < 34; i++) ctx.views.set(i, { agent });
  assert.equal(construction(ctx, 'A').length, 16);
});
