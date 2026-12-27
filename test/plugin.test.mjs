import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const CLI = path.join(ROOT, 'scripts', 'swarm-village.mjs');

test('plugin manifest, marketplace and package agree', () => {
  const pkg = json('package.json'), plugin = json('.claude-plugin/plugin.json'), market = json('.claude-plugin/marketplace.json');
  assert.equal(plugin.name, 'swarm-village');
  assert.equal(plugin.version, pkg.version, 'bump .claude-plugin/plugin.json with package.json');
  assert.deepEqual(market.plugins.map((p) => [p.name, p.source]), [['swarm-village', './']]);
  assert.equal(pkg.bin['swarm-village'], 'scripts/swarm-village.mjs');
  // A top-level bin/ lands on Claude's PATH and blocks claude.ai installs.
  assert.equal(fs.existsSync(path.join(ROOT, 'bin')), false);
});

test('plugin hooks: SessionStart is a command, the rest post to the local village', () => {
  const { hooks } = json('hooks/hooks.json');
  const [start] = hooks.SessionStart[0].hooks;
  assert.equal(start.type, 'command');
  assert.equal(start.command, 'node');
  assert.deepEqual(start.args, ['${CLAUDE_PLUGIN_ROOT}/scripts/swarm-village.mjs', 'hook-session-start']);
  for (const ev of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd']) {
    const [hook] = hooks[ev][0].hooks;
    assert.deepEqual(hook, { type: 'http', url: 'http://127.0.0.1:4747/hook', timeout: 2 }, ev);
    assert.deepEqual(json('hooks.settings.json').hooks[ev], hooks[ev], ev);
  }
  assert.equal(json('hooks.settings.json').hooks.SessionStart, undefined, 'SessionStart cannot be an http hook');
});

function cli(args, input, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}

test('hook-session-start forwards the payload silently to a running village', async (t) => {
  const { version } = json('package.json');
  const posts = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/api/health') return res.end(JSON.stringify({ app: 'swarm-village', version, pid: process.pid, agents: 0 }));
      if (req.method === 'POST' && req.url === '/hook') posts.push(JSON.parse(body));
      res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const payload = { hook_event_name: 'SessionStart', session_id: 's1', cwd: 'C:/work' };
  const result = await cli(['hook-session-start', '--port', String(server.address().port)], JSON.stringify(payload));
  assert.equal(result.code, 0);
  assert.equal(result.out, '', 'stdout becomes model context, so it must stay empty');
  assert.deepEqual(posts, [payload]);
});

test('hook-session-start exits 0 quietly when nothing is listening', async () => {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-hook-'));
  const result = await cli(['hook-session-start', '--port', String(port)], '{"hook_event_name":"SessionStart"}',
    { SWARM_VILLAGE_NO_START: '1', SWARM_VILLAGE_HOME: home });
  assert.equal(result.code, 0);
  assert.equal(result.out, '');
  fs.rmSync(home, { recursive: true, force: true });
});

test('the server drops a duplicate event posted by both plugin and settings hooks', async (t) => {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-dedupe-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], {
    env: { ...process.env, SWARM_VILLAGE_PORT: String(port), SWARM_VILLAGE_HOME: home, SWARM_SUPABASE_URL: '', SWARM_SUPABASE_PUBLISHABLE_KEY: '' },
    stdio: 'ignore',
  });
  t.after(() => { server.kill(); fs.rmSync(home, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  const event = { hook_event_name: 'PreToolUse', session_id: 's1', tool_use_id: 'tu1', tool_name: 'Read', tool_input: { file_path: 'a.js' } };
  const post = () => fetch(base + '/hook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event) });
  await post(); await post();
  await fetch(base + '/hook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...event, tool_use_id: 'tu2' }) });
  const state = await (await fetch(base + '/api/state')).json();
  assert.equal(state.sessions.s1.toolCount, 2);
});
