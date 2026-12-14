import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function village(t, env = {}) {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-lifecycle-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], {
    env: { ...process.env, SWARM_VILLAGE_PORT: String(port), SWARM_VILLAGE_HOME: home, SWARM_RELAY_URL: 'off', ...env },
    stdio: 'ignore',
  });
  t.after(() => { server.kill(); fs.rmSync(home, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch {}
    await sleep(100);
  }
  const hook = (ev) => fetch(base + '/hook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ev) });
  const state = async () => (await fetch(base + '/api/state')).json();
  return { hook, state };
}

test('a resumed subagent that stops again within seconds is shown as finished', async (t) => {
  const { hook, state } = await village(t);
  const ev = { session_id: 's', agent_id: 'a1', agent_type: 'Explore' };
  await hook({ ...ev, hook_event_name: 'SubagentStart' });
  await hook({ ...ev, hook_event_name: 'SubagentStop', last_assistant_message: 'first report' });
  await hook({ ...ev, hook_event_name: 'SubagentStart', source: 'resume' });
  assert.equal((await state()).agents.a1.status, 'working');
  await hook({ ...ev, hook_event_name: 'SubagentStop', last_assistant_message: 'second report' });
  const a = (await state()).agents.a1;
  assert.equal(a.status, 'done');
  assert.equal(a.result, 'second report');
});

test('an exact repeat of a stop event is still dropped', async (t) => {
  const { hook, state } = await village(t);
  const ev = { session_id: 's', agent_id: 'a1', agent_type: 'Explore' };
  await hook({ ...ev, hook_event_name: 'SubagentStart' });
  const stop = { ...ev, hook_event_name: 'SubagentStop', last_assistant_message: 'done' };
  await hook(stop);
  await hook({ ...ev, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_use_id: 't1', tool_input: {} });
  await hook(stop); // the second copy of the same stop, as sent by a doubled hook install
  assert.equal((await state()).agents.a1.toolCount, 1);
});

test('subagents of a session that went silent are swept as finished', async (t) => {
  const { hook, state } = await village(t, { SWARM_VILLAGE_STALE_MS: '1200' });
  await hook({ hook_event_name: 'SubagentStart', session_id: 'gone', agent_id: 'ghost', agent_type: 'Explore' });
  await hook({ hook_event_name: 'SubagentStart', session_id: 'alive', agent_id: 'busy', agent_type: 'Explore' });
  for (let i = 0; i < 8; i++) {
    await sleep(400);
    await hook({ hook_event_name: 'PreToolUse', session_id: 'alive', tool_name: 'Bash', tool_use_id: 'main' + i, tool_input: {} });
  }
  const s = await state();
  assert.equal(s.agents.ghost.status, 'done');
  assert.equal(s.agents.ghost.lost, true);
  assert.equal(s.agents.busy.status, 'spawning', 'an agent whose session is still active is kept');
});
