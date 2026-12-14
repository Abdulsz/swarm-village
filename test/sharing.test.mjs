import test from 'node:test';
import assert from 'node:assert/strict';
import { contentPolicy } from '../server/multiplayer-config.mjs';

globalThis.matchMedia = () => ({ matches: false });
const { construction } = await import('../public/js/sharing.js');
delete globalThis.matchMedia;

test('the local page never connects to a remote origin, with or without multiplayer', () => {
  const directive = profile => contentPolicy(4760, profile).split('; ').find(s => s.startsWith('connect-src'));
  assert.equal(directive({ relay: '/relay' }), directive(null));
  assert.doesNotMatch(directive(null), /https:|supabase|\*/);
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
