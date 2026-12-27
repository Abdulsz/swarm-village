import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function village(t, env = {}, { manualClock = false } = {}) {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-lifecycle-'));
  const args = [path.join(ROOT, 'server', 'server.mjs')];
  const clock = path.join(home, 'clock');
  const setTime = (ms) => fs.utimesSync(clock, new Date(ms), new Date(ms));
  if (manualClock) {
    // Keep the real sweep interval, but age sessions only when the test advances time.
    fs.writeFileSync(clock, '');
    setTime(10000);
    const preload = `import fs from 'node:fs'; Date.now = () => fs.statSync(${JSON.stringify(clock)}).mtimeMs;`;
    args.unshift('--import', 'data:text/javascript,' + encodeURIComponent(preload));
  }
  const server = spawn(process.execPath, args, {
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
  return { hook, state, setTime };
}

test('a resumed subagent clears its previous report until it finishes again', async (t) => {
  const { hook, state } = await village(t);
  const ev = { session_id: 's', agent_id: 'a1', agent_type: 'Explore' };
  await hook({ ...ev, hook_event_name: 'SubagentStart' });
  await hook({ ...ev, hook_event_name: 'SubagentStop', last_assistant_message: 'first report' });
  await hook({ session_id: 's', hook_event_name: 'PostToolUse', tool_name: 'Agent',
    tool_response: { agentId: 'a1', status: 'completed', totalTokens: 120, totalDurationMs: 900 } });
  const finished = (await state()).agents.a1;
  assert.equal(finished.result, 'first report');
  assert.equal(finished.tokens, 120);
  assert.equal(finished.durationMs, 900);
  await hook({ ...ev, hook_event_name: 'SubagentStart', source: 'resume' });
  const resumed = (await state()).agents.a1;
  assert.equal(resumed.status, 'working');
  assert.equal(resumed.endedAt, null);
  assert.equal(resumed.result, '');
  assert.equal(resumed.tokens, undefined);
  assert.equal(resumed.durationMs, undefined);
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
  const { hook, state, setTime } = await village(t, { SWARM_VILLAGE_STALE_MS: '1200' }, { manualClock: true });
  await hook({ hook_event_name: 'SubagentStart', session_id: 'gone', agent_id: 'ghost', agent_type: 'Explore' });
  await hook({ hook_event_name: 'SubagentStart', session_id: 'alive', agent_id: 'busy', agent_type: 'Explore' });
  setTime(10800);
  await hook({ hook_event_name: 'PreToolUse', session_id: 'alive', tool_name: 'Bash', tool_use_id: 'main', tool_input: {} });
  setTime(11600);
  let s = await state();
  for (let i = 0; i < 50 && s.agents.ghost.status !== 'done'; i++) {
    await sleep(100);
    s = await state();
  }
  assert.equal(s.agents.ghost.status, 'done');
  assert.equal(s.agents.ghost.lost, true);
  assert.equal(s.agents.busy.status, 'spawning', 'an agent whose session is still active is kept');
  await hook({ hook_event_name: 'SubagentStart', session_id: 'gone', agent_id: 'ghost', source: 'resume' });
  const resumed = (await state()).agents.ghost;
  assert.equal(resumed.status, 'working');
  assert.equal(resumed.lost, undefined);
  assert.equal(resumed.result, '');
});

test("Claude Code's untyped helper agents stay out of the town, launched agents still show", async (t) => {
  const { hook, state } = await village(t);
  await hook({ hook_event_name: 'SubagentStart', session_id: 's', agent_id: 'helper' });
  await hook({ hook_event_name: 'SubagentStop', session_id: 's', agent_id: 'helper', last_assistant_message: 'commit and push it' });
  await hook({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Agent', tool_use_id: 'L1', tool_input: { description: 'look around' } });
  await hook({ hook_event_name: 'SubagentStart', session_id: 's', agent_id: 'launched' });
  await hook({ hook_event_name: 'SubagentStart', session_id: 's', agent_id: 'typed', agent_type: 'Explore' });
  const s = await state();
  assert.equal(s.agents.helper, undefined);
  assert.equal(s.agents.launched.description, 'look around');
  assert.equal(s.agents.typed.type, 'Explore');
});

test('the main session is idle between turns and busy from the prompt until Stop', async (t) => {
  const { hook, state } = await village(t);
  await hook({ hook_event_name: 'SessionStart', session_id: 'm' });
  assert.equal((await state()).sessions.m.busy, false);
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'm', prompt: 'hi' });
  const busy = (await state()).sessions.m;
  assert.equal(busy.busy, true);
  assert.ok(busy.busySince > 0);
  await hook({ hook_event_name: 'PreToolUse', session_id: 'm', tool_name: 'Read', tool_use_id: 'r1', tool_input: {} });
  assert.equal((await state()).sessions.m.busySince, busy.busySince, 'the turn timer keeps its start');
  await hook({ hook_event_name: 'Stop', session_id: 'm' });
  const idle = (await state()).sessions.m;
  assert.equal(idle.busy, false);
  assert.equal(idle.busySince, null);
});

test('a closed session leaves with its agents, and only new work brings it back', async (t) => {
  const { hook, state } = await village(t);
  const agent = { session_id: 'closed', agent_id: 'a1', agent_type: 'Explore' };
  await hook({ ...agent, hook_event_name: 'SubagentStart' });
  await hook({ hook_event_name: 'SubagentStart', session_id: 'open', agent_id: 'b1', agent_type: 'Explore' });
  await hook({ hook_event_name: 'SessionEnd', session_id: 'closed', reason: 'prompt_input_exit' });
  let s = await state();
  assert.deepEqual(Object.keys(s.sessions), ['open']);
  assert.deepEqual(Object.keys(s.agents), ['b1']);
  // Late events and unknown sessions do not add one.
  await hook({ ...agent, hook_event_name: 'SubagentStop', last_assistant_message: 'late' });
  await hook({ hook_event_name: 'Stop', session_id: 'closed' });
  await hook({ hook_event_name: 'SessionEnd', session_id: 'never-seen', reason: 'other' });
  s = await state();
  assert.deepEqual(Object.keys(s.sessions), ['open']);
  assert.deepEqual(Object.keys(s.agents), ['b1']);
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'closed', prompt: 'hi again' });
  await hook({ hook_event_name: 'Stop', session_id: 'closed', last_assistant_message: 'hello' });
  assert.equal((await state()).sessions.closed.busy, false);
});

test('the session menu hides quiet sessions but never the one on screen', async () => {
  const { menuSessions, QUIET_SESSION_MS } = await import('../public/js/sessions.js');
  const now = 10 * QUIET_SESSION_MS;
  const sessions = Object.fromEntries([['old', QUIET_SESSION_MS], ['idle', QUIET_SESSION_MS - 1], ['new', 0]]
    .map(([id, ago]) => [id, { id, lastSeen: now - ago }]));
  const ids = (current) => menuSessions(sessions, current, now).map((s) => s.id);
  assert.deepEqual(ids('new'), ['new', 'idle']);
  assert.deepEqual(ids('old'), ['new', 'idle', 'old']);
  assert.deepEqual(ids(null), ['new', 'idle']);
});

test('Codex agents get their task name when a start is missed or a launch failed', async (t) => {
  const { hook, state } = await village(t);
  const base = { session_id: 'cx', source: 'codex' };
  const launch = (id, name) => hook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: id, tool_input: { subagent_type: name, description: name } });
  const launched = (id) => hook({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: id, tool_input: {} });
  await launch('t1', 'failed'); // Codex sends nothing more about a launch that failed
  await launch('t2', 'docs'); await launched('t2');
  await hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'a', agent_type: 'default' });
  await launch('t3', 'tests'); await launched('t3');
  await hook({ ...base, hook_event_name: 'PreToolUse', agent_id: 'b', agent_type: 'default', tool_name: 'Bash', tool_use_id: 'x', tool_input: { command: 'npm test' } });
  await hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'b', agent_type: 'default' }); // late
  const { agents } = await state();
  assert.equal(agents.a.description, 'docs');
  assert.equal(agents.b.description, 'tests');
});

test('an isolated agent shows its branch and leaves the session folder alone', async (t) => {
  const { hook, state } = await village(t);
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-worktree-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { stdio: 'ignore' });
  git('init');
  git('commit', '--allow-empty', '-m', 'init');
  const tree = path.join(repo, '.claude', 'worktrees', 'agent-a');
  git('worktree', 'add', '-b', 'feature/a', tree);
  const start = (session_id, agent_id, cwd) => hook({ hook_event_name: 'SubagentStart', session_id, agent_id, agent_type: 'Explore', cwd });

  await hook({ hook_event_name: 'SessionStart', session_id: 'main', cwd: repo });
  await start('main', 'isolated', tree);
  await start('main', 'shared', repo);
  let s = await state();
  assert.equal(s.sessions.main.cwd, repo);
  assert.equal(s.agents.isolated.branch, 'feature/a');
  assert.equal(s.agents.isolated.cwd, tree);
  assert.equal(s.agents.shared.branch, null);

  // A session that itself runs in a worktree shares it with its agents.
  await hook({ hook_event_name: 'SessionStart', session_id: 'inside', cwd: tree });
  await start('inside', 'together', tree);
  // After a server restart an agent can be the first to report.
  await start('restarted', 'first', tree);
  await start('restarted', 'second', repo);
  s = await state();
  assert.equal(s.agents.together.branch, null);
  assert.equal(s.agents.first.branch, 'feature/a');
  assert.equal(s.sessions.restarted.cwd, repo);

  // Claude Code removes an unchanged worktree when its agent finishes.
  git('worktree', 'remove', '--force', tree);
  await hook({ hook_event_name: 'SubagentStop', session_id: 'main', agent_id: 'isolated', agent_type: 'Explore', cwd: tree, last_assistant_message: 'done' });
  s = await state();
  assert.equal(s.agents.isolated.status, 'done');
  assert.equal(s.agents.isolated.branch, 'feature/a');
  assert.equal(s.sessions.main.cwd, repo);
});
