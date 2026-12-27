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

// A stand-in `claude` that records its arguments and answers the two list commands.
async function installWith(t, { plugins = [], marketplaces = [], failOn = '' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-install-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'log'), script = path.join(dir, 'fake.cjs');
  fs.writeFileSync(log, '');
  fs.writeFileSync(script, `const args = process.argv.slice(2).join(' ');
    if (args === 'plugin list --json') console.log(${JSON.stringify(JSON.stringify(plugins))});
    else if (args === 'plugin marketplace list --json') console.log(${JSON.stringify(JSON.stringify(marketplaces))});
    else if (args !== '--version') require('fs').appendFileSync(${JSON.stringify(log)}, args + '\\n');
    if (${JSON.stringify(failOn)} && args.startsWith(${JSON.stringify(failOn)})) process.exit(1);`);
  fs.writeFileSync(path.join(dir, 'claude.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const result = await cli(['install'], '', { [key]: dir + path.delimiter + process.env[key], CLAUDE_CONFIG_DIR: dir });
  return { ...result, calls: fs.readFileSync(log, 'utf8').trim().split('\n') };
}
const ADD = 'plugin marketplace add Abdulsz/swarm-village', REFRESH = 'plugin marketplace update swarm-village';
const INSTALL = 'plugin install swarm-village@swarm-village', UPDATE = 'plugin update swarm-village@swarm-village --scope user';
const ours = { id: 'swarm-village@swarm-village', scope: 'user', enabled: true }, market = { name: 'swarm-village' };

test('install adds the plugin the first time and updates it after that', async (t) => {
  const fresh = await installWith(t, {});
  assert.equal(fresh.code, 0, fresh.err);
  assert.deepEqual(fresh.calls, [ADD, INSTALL]);
  assert.match(fresh.out, /Installed the Swarm Village plugin/);
  const again = await installWith(t, { plugins: [ours], marketplaces: [market] });
  assert.equal(again.code, 0, again.err);
  assert.deepEqual(again.calls, [ADD, REFRESH, UPDATE]);
  assert.match(again.out, /up to date/);
  // An old marketplace copy, or a copy in one project only, still ends in a current user install.
  const project = await installWith(t, { plugins: [{ ...ours, scope: 'project' }], marketplaces: [market] });
  assert.deepEqual(project.calls, [ADD, REFRESH, INSTALL]);
});

test('install reports a failed update and a plugin that is turned off', async (t) => {
  const failed = await installWith(t, { plugins: [ours], marketplaces: [market], failOn: REFRESH });
  assert.equal(failed.code, 1);
  assert.match(failed.err, /update failed/);
  assert.deepEqual(failed.calls, [ADD, REFRESH]);
  const off = await installWith(t, { plugins: [{ ...ours, enabled: false }], marketplaces: [market] });
  assert.equal(off.code, 0);
  assert.match(off.out, /claude plugin enable/);
  assert.doesNotMatch(off.out, /up to date/);
});
