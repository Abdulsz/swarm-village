import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalize, SOURCES } from '../server/adapters.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'swarm-village.mjs');
const SHIM = path.join(ROOT, 'scripts', 'swarm-hook.mjs');
const WINDOWS = process.platform === 'win32';
const EVENTS = ['SessionStart', 'PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop', 'Stop'];
const ALLOWED = new Set([
  'hook_event_name', 'session_id', 'cwd', 'tool_name', 'tool_input', 'tool_use_id', 'tool_response',
  'agent_id', 'agent_type', 'last_assistant_message', 'agent_transcript_path', 'error', 'source',
]);
const session = { session_id: 'parent', cwd: 'C:/work' };
const extras = {
  transcript_path: 'private.jsonl', turn_id: 'turn', model: 'model', permission_mode: 'default',
  prompt: 'private', user_email: 'me@example.org', email: 'me@example.org', random: 'value',
};
const bash = { tool_name: 'Bash', tool_input: { command: 'echo hi' }, tool_use_id: 'exec-94ed' };
const pre = { hook_event_name: 'PreToolUse', ...session, ...bash };

test('Codex events retain only the fields used by the village and leave the payload intact', () => {
  assert.ok(SOURCES.includes('codex') && SOURCES.includes('claude'));
  const agent = { agent_id: '01a2', agent_type: 'default' };
  const stop = { last_assistant_message: 'pong' };
  const result = { ...agent, ...stop, agent_transcript_path: 'agent.jsonl' };
  const post = { ...bash, tool_response: { stdout: 'hi' } };
  const failure = { ...bash, error: 'failed' };
  for (const [hook_event_name, fields, expected] of [
    ['SessionStart', { source: 'startup' }, {}],
    ['PreToolUse', bash, bash],
    ['PreToolUse', {
      tool_name: 'collaborationspawn_agent', tool_input: { task_name: 'explorer', message: 'gAAAAAB...' },
    }, { tool_name: 'Agent', tool_input: { subagent_type: 'explorer', description: 'explorer' } }],
    ['PreToolUse', {
      tool_name: 'apply_patch', tool_input: { input: '*** Begin Patch\n*** Update File: a b.js\n+secret\n*** Add File: c' },
    }, { tool_name: 'Edit', tool_input: { file_path: 'a b.js' } }],
    ['PostToolUse', post, bash], // tool output never leaves the shim
    ['PostToolUseFailure', failure, failure],
    ['SubagentStart', agent, agent],
    ['SubagentStop', { ...result, stop_hook_active: false }, result],
    ['Stop', { ...stop, stop_hook_active: false }, stop],
  ]) {
    const payload = { hook_event_name, ...session, ...extras, ...fields };
    const before = structuredClone(payload);
    const event = normalize('codex', payload);
    assert.notEqual(event, payload);
    assert.deepEqual(event, { hook_event_name, ...session, ...expected, source: 'codex' });
    assert.ok(Object.keys(event).every((key) => ALLOWED.has(key)));
    assert.deepEqual(payload, before);
  }
});

test('Codex tool aliases, safe summaries and pass-through tools', () => {
  const tool = (tool_name, tool_input) => normalize('codex', { ...pre, tool_name, tool_input });
  const check = (name, input, tool_name, tool_input) => {
    assert.deepEqual(tool(name, input), { ...pre, tool_name, tool_input, source: 'codex' });
  };
  check('spawn_agent', { agent_type: 'worker', message: 'opaque' }, 'Agent', { subagent_type: 'worker', description: 'subagent' });
  check('spawn_agent', {}, 'Agent', { subagent_type: 'default', description: 'subagent' });
  check('collaboration.spawn_agent', { task_name: 'review', message: 'private', prompt: 'private' },
    'Agent', { subagent_type: 'review', description: 'review' });
  for (const name of ['other.spawn_agent', 'collaboration.spawn_agent_extra', 'collaborationXspawn_agent', 'collaboration.shell']) {
    check(name, { message: 'private' }, name, {});
  }
  check('collaborationwait_agent', { timeout_ms: 30000 }, 'wait_agent', {});
  // MCP and other tools keep only the fields the town draws: no arbitrary arguments.
  check('mcp__db__query', { query: 'select 1', password: 'hunter2', rows: [1] }, 'mcp__db__query', { query: 'select 1' });
  check('apply_patch', { other: 1, patch: '*** Add File: file.js\r\n+line' }, 'Edit', { file_path: 'file.js' });
  check('apply_patch', { command: '*** Delete File: old.js' }, 'Edit', { file_path: 'old.js' });
  check('apply_patch', { input: '+no path' }, 'Edit', {});
  for (const name of ['shell', 'exec_command', 'local_shell', 'unified_exec']) {
    check(name, { command: ['echo', 'hi'], workdir: '.' }, 'Bash', { command: 'echo hi' });
    check(name, { cmd: 'pwd' }, 'Bash', { command: 'pwd' });
    check(name, { command: false }, 'Bash', {});
  }
  const kept = { command: 'ls', description: 'list' };
  check('Bash', { ...kept, cwd: 'a', workdir: 'b', secret: 123 }, 'Bash', kept);
  check('Bash', { command: ['a'], description: false }, 'Bash', {});
  for (const name of ['mcp__server__tool', 'update_plan']) check(name, { a: [1] }, name, {});
});

test('invalid sources, payloads, events and field types are dropped', () => {
  for (const hook_event_name of ['UserPromptSubmit', 'SessionEnd', 'PermissionRequest', 'PreModelRequest',
    'PostModelRequest', 'PreCompact', 'PostCompact', 'Interrupt', 'unknown', null]) {
    assert.equal(normalize('codex', { hook_event_name }), null);
  }
  for (const value of [null, undefined, 99, 'string', [], new Date(), Object.create(pre)]) {
    assert.equal(normalize('codex', value), null);
  }
  assert.equal(normalize('unknown', pre), null);
  assert.deepEqual(normalize('codex', {
    hook_event_name: 'PostToolUse', session_id: 1, cwd: null, tool_name: {}, tool_input: [],
    tool_use_id: false, tool_response: 3, agent_id: {}, last_assistant_message: ['hi'], error: null,
  }), { hook_event_name: 'PostToolUse', tool_input: {}, source: 'codex' });
  for (const tool_response of ['ok', [1], { result: 'x' }]) {
    const payload = { ...pre, hook_event_name: 'PostToolUse', tool_name: 'shell', tool_input: { raw: true }, tool_response };
    const { tool_response: _dropped, ...rest } = payload;
    assert.deepEqual(normalize('claude', { ...payload, ...extras }), { ...rest, tool_input: {}, source: 'claude' });
    assert.equal(normalize('codex', payload).tool_response, undefined);
  }
  // Only an Agent result's bookkeeping numbers survive, to finish the child agent.
  const done = normalize('claude', { ...pre, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'x', prompt: 'p', run_in_background: true, extra: 'no' },
    tool_response: { agentId: 'a1', status: 'completed', totalTokens: 5, totalDurationMs: 9, content: [{ text: 'private report' }] } });
  assert.deepEqual(done.tool_input, { subagent_type: 'x', prompt: 'p', run_in_background: true });
  assert.deepEqual(done.tool_response, { agentId: 'a1', status: 'completed', totalTokens: 5, totalDurationMs: 9 });
});

function sandbox(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm codex '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return {
    ...process.env, CODEX_HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude'),
    SWARM_VILLAGE_HOME: path.join(home, 'village'), SWARM_VILLAGE_NO_START: '1', SWARM_VILLAGE_PORT: '4747',
  };
}

function run(env, bin, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, windowsHide: true, stdio: 'pipe' });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}

async function capture(t) {
  const posts = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8').on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/api/health') return res.end('{"app":"swarm-village"}');
      if (req.method === 'POST' && req.url === '/hook') {
        posts.push({ type: req.headers['content-type'], body: JSON.parse(body) });
      }
      res.end('{"hookSpecificOutput":{"additionalContext":"x"}}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { posts, port: String(server.address().port) };
}

function silent({ code, out, err }) {
  assert.equal(code, 0, err);
  assert.equal(out, '', 'stdout becomes model context');
}

test('shim posts normalized JSON silently and accepts the port from the environment', async (t) => {
  const env = sandbox(t);
  const { port, posts } = await capture(t);
  const args = [SHIM, '--source', 'codex'];
  silent(await run(env, process.execPath, [...args, '--port', port], JSON.stringify({ ...pre, ...extras })));
  const start = { ...session, hook_event_name: 'SessionStart' };
  silent(await run({ ...env, SWARM_VILLAGE_PORT: port, SWARM_VILLAGE_NO_START: '0' },
    process.execPath, args, JSON.stringify({ ...start, source: 'startup' })));
  assert.deepEqual(posts, [pre, start].map((event) => ({ type: 'application/json', body: { ...event, source: 'codex' } })));
  assert.equal(fs.existsSync(env.SWARM_VILLAGE_HOME), false);
});

test('Codex shim posts only the launch label for collaboration.spawn_agent', async (t) => {
  const { port, posts } = await capture(t);
  const input = {
    ...pre, ...extras, tool_name: 'collaboration.spawn_agent',
    tool_input: { task_name: 'review', message: 'private instructions', prompt: 'private prompt' },
  };
  silent(await run(sandbox(t), process.execPath, [SHIM, '--source', 'codex', '--port', port], JSON.stringify(input)));
  assert.deepEqual(posts, [{
    type: 'application/json',
    body: {
      ...pre, source: 'codex', tool_name: 'Agent',
      tool_input: { subagent_type: 'review', description: 'review' },
    },
  }]);
});

test('shim exits quietly and promptly with a stopped village', async (t) => {
  const env = sandbox(t);
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = String(probe.address().port);
  await new Promise((resolve) => probe.close(resolve));
  const start = Date.now();
  silent(await run(env, process.execPath, [SHIM, '--source', 'codex', '--port', port], '{"hook_event_name":"SessionStart"}'));
  assert.ok(Date.now() - start < 3000);
  assert.equal(fs.existsSync(env.SWARM_VILLAGE_HOME), false);
});

test('shim drops invalid, oversized and ignored input without posting', async (t) => {
  const env = sandbox(t);
  const { port, posts } = await capture(t);
  env.SWARM_VILLAGE_PORT = port;
  for (const input of ['{', '{"hook_event_name":"UserPromptSubmit"}', JSON.stringify({ ...pre, padding: 'x'.repeat(4_000_000) })]) {
    silent(await run(env, process.execPath, [SHIM, '--source', 'codex'], input));
  }
  for (const args of [['--source', 'unknown'], ['--source', 'codex', '--port', '65536']]) {
    silent(await run(env, process.execPath, [SHIM, ...args], JSON.stringify(pre)));
  }
  assert.deepEqual(posts, []);
});

async function cli(env, ...args) {
  const { code, out, err } = await run(env, process.execPath, [CLI, ...args]);
  assert.equal(code, 0, err);
  return out;
}

const read = (file) => fs.readFileSync(file, 'utf8');
const backups = (home) => fs.readdirSync(home).filter((name) => /^hooks\.json\.swarm-village-.*\.bak$/.test(name));

test('Codex install, reinstall, status, previews and uninstall preserve other settings', async (t) => {
  const env = sandbox(t);
  const home = env.CODEX_HOME;
  const file = path.join(home, 'hooks.json');
  const foreign = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo other' }] };
  const original = { description: 'my hooks', hooks: { PreToolUse: [foreign] } };
  fs.writeFileSync(file, JSON.stringify(original));

  function checkInstalled(port) {
    const { description, hooks } = JSON.parse(read(file));
    assert.equal(description, original.description);
    assert.deepEqual(Object.keys(hooks).sort(), [...EVENTS].sort());
    assert.deepEqual(hooks.PreToolUse[0], foreign);
    for (const ev of EVENTS) {
      assert.equal(hooks[ev].length, ev === 'PreToolUse' ? 2 : 1);
      const group = hooks[ev].at(-1);
      const [handler] = group.hooks;
      const { command, commandWindows } = handler;
      assert.ok(command.includes(process.execPath));
      assert.ok(command.includes(SHIM));
      assert.ok(command.endsWith(`--source codex --port ${port}`));
      if (WINDOWS) {
        assert.ok(commandWindows.startsWith("& '"));
        assert.equal(commandWindows, command);
      } else {
        assert.ok(command.startsWith("'"));
      }
      assert.deepEqual(group, { hooks: [{
        type: 'command', command, ...(WINDOWS ? { commandWindows } : {}), timeout: ev === 'SessionStart' ? 30 : 15,
      }] });
    }
  }

  const installed = await cli(env, 'install-codex');
  checkInstalled(4747);
  assert.ok(installed.includes(file));
  assert.match(installed, /trust.*\/hooks/);
  assert.match(installed, /SWARM_VILLAGE_NO_START=1/);
  const copies = backups(home);
  assert.equal(copies.length, 1);
  assert.ok(installed.includes(path.join(home, copies[0])));
  assert.equal(read(path.join(home, copies[0])), JSON.stringify(original));
  const before = read(file);
  assert.match(await cli(env, 'install-codex'), /already installed — nothing to change/);
  assert.equal(read(file), before);
  assert.deepEqual(backups(home), copies);

  await cli(env, 'install-codex', '--port', '5000');
  checkInstalled(5000);
  assert.equal(backups(home).length, 2);
  const status = await cli(env, 'status');
  assert.match(status, /Codex hooks\s+6 installed/);
  assert.ok(status.includes(file));
  const updated = read(file);
  const preview = await cli(env, 'install-codex', '--dry-run');
  assert.ok(preview.includes(file));
  assert.deepEqual(JSON.parse(preview.slice(preview.indexOf('\n'))), JSON.parse(before));
  const removal = await cli(env, 'uninstall-codex', '--dry-run');
  assert.deepEqual(JSON.parse(removal.slice(removal.indexOf('\n'))), original);
  assert.equal(read(file), updated);
  assert.equal(backups(home).length, 2);

  await cli(env, 'uninstall-codex');
  assert.deepEqual(JSON.parse(read(file)), original);
  assert.equal(backups(home).length, 3);
  const restored = read(file);
  assert.match(await cli(env, 'uninstall-codex'), /nothing to remove/);
  assert.equal(read(file), restored);
  assert.equal(backups(home).length, 3);
});

test('agent aliases respect --codex-file and remove an empty hooks key', async (t) => {
  const env = sandbox(t);
  const file = path.join(env.CODEX_HOME, 'custom hooks.json');
  const options = ['--agent', 'codex', '--codex-file', file];
  await cli(env, 'install', ...options, '--dry-run');
  assert.equal(fs.existsSync(file), false);
  await cli(env, 'install', ...options);
  assert.deepEqual(Object.keys(JSON.parse(read(file)).hooks), EVENTS);
  await cli(env, 'uninstall', ...options);
  assert.deepEqual(JSON.parse(read(file)), {});
  assert.equal(fs.existsSync(path.join(env.CODEX_HOME, 'hooks.json')), false);
  assert.equal(fs.existsSync(env.CLAUDE_CONFIG_DIR), false);
});

test('default and explicit Claude uninstall still remove only the local HTTP hooks', async (t) => {
  const env = sandbox(t);
  const file = path.join(env.CLAUDE_CONFIG_DIR, 'settings.json');
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR);
  const foreign = { type: 'command', command: 'node swarm-hook.mjs --source codex' };
  const original = { hooks: { Stop: [{ hooks: [foreign] }] } };
  fs.writeFileSync(file, JSON.stringify(original));
  for (const args of [['uninstall'], ['uninstall', '--agent', 'claude'], ['uninstall-hooks']]) {
    await cli(env, 'install-hooks');
    const { hooks } = JSON.parse(read(file));
    assert.equal(hooks.SessionStart, undefined);
    const entry = { type: 'http', url: 'http://127.0.0.1:4747/hook', timeout: 2 };
    assert.deepEqual(hooks.PostToolUseFailure, [{ matcher: '*', hooks: [entry] }]);
    assert.deepEqual(hooks.Stop, [...original.hooks.Stop, { hooks: [entry] }]);
    await cli(env, ...args);
    assert.deepEqual(JSON.parse(read(file)), original);
  }
  assert.equal(fs.existsSync(path.join(env.CODEX_HOME, 'hooks.json')), false);
});

test('uninstall checks both command fields and preserves mixed groups and empty foreign groups', async (t) => {
  const env = sandbox(t);
  const file = path.join(env.CODEX_HOME, 'hooks.json');
  const command = 'node swarm-hook.mjs --source codex --port 5000';
  const other = [
    { type: 'command', command: 'node swarm-hook.mjs --source claude' },
    { type: 'command', command: 'echo --source codex' },
    { type: 'http', command },
  ];
  const group = { matcher: '.*', hooks: [...other, { type: 'command', command: 'other', commandWindows: command }] };
  fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [group, { hooks: [] }], Other: [] } }));
  await cli(env, 'uninstall-codex');
  assert.deepEqual(JSON.parse(read(file)), { hooks: { Stop: [{ ...group, hooks: other }, { hooks: [] }], Other: [] } });
});

test('installer refuses invalid settings and unknown agents without writing', async (t) => {
  const env = sandbox(t);
  const file = path.join(env.CODEX_HOME, 'hooks.json');
  for (const raw of ['{oops', 'null', '[]', '{"hooks":null}', '{"hooks":[]}', '{"hooks":"invalid"}']) {
    fs.writeFileSync(file, raw);
    const { code, err } = await run(env, process.execPath, [CLI, 'install-codex']);
    assert.notEqual(code, 0);
    assert.match(err, /Refusing to edit/);
    assert.equal(read(file), raw);
  }
  assert.deepEqual(backups(env.CODEX_HOME), []);
  const { code, err } = await run(env, process.execPath, [CLI, 'uninstall', '--agent', 'unknown']);
  assert.notEqual(code, 0);
  assert.match(err, /Unknown --agent.*unknown/);
});

test('installed hook command runs through the platform shell and posts the event', async (t) => {
  const env = sandbox(t);
  const { port, posts } = await capture(t);
  await cli(env, 'install', '--agent', 'codex', '--port', port);
  const { hooks } = JSON.parse(read(path.join(env.CODEX_HOME, 'hooks.json')));
  const [handler] = hooks.PreToolUse[0].hooks;
  const shell = WINDOWS ? 'powershell' : 'sh';
  const args = WINDOWS ? ['-NoProfile', '-Command', handler.commandWindows] : ['-c', handler.command];
  try {
    silent(await run(env, shell, args, JSON.stringify({ ...pre, ...extras })));
  } catch (error) {
    if (error.code === 'ENOENT') return t.skip(`${shell} is unavailable`);
    throw error;
  }
  assert.deepEqual(posts, [{ type: 'application/json', body: { ...pre, source: 'codex' } }]);
});

test('a village started by the installed SessionStart hook releases the pipes and stays up', async (t) => {
  const env = sandbox(t);
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = String(probe.address().port);
  await new Promise((r) => probe.close(r));
  await cli(env, 'install', '--agent', 'codex', '--port', port);
  const [handler] = JSON.parse(read(path.join(env.CODEX_HOME, 'hooks.json'))).hooks.SessionStart[0].hooks;
  const [shell, args] = WINDOWS ? ['powershell', ['-NoProfile', '-Command', handler.commandWindows]] : ['sh', ['-c', handler.command]];
  const health = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/api/health`)).json(); } catch { return null; } };
  t.after(async () => { const h = await health(); if (h) { process.kill(h.pid); await new Promise((r) => setTimeout(r, 300)); } });
  // Codex waits for "close", not "exit": a village holding the pipes would run into the timeout.
  const closed = await new Promise((resolve) => {
    const child = spawn(shell, args, { env: { ...env, SWARM_VILLAGE_NO_START: '0', SWARM_RELAY_URL: 'off' }, stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); resolve(false); }, handler.timeout * 1000);
    child.stdout.resume(); child.stderr.resume();
    child.on('close', () => { clearTimeout(timer); resolve(true); });
    child.stdin.end(JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'cx', cwd: env.CODEX_HOME }));
  });
  assert.equal(closed, true, 'the hook kept its pipes open until the timeout');
  assert.equal((await health())?.app, 'swarm-village');
  const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
  assert.deepEqual(Object.keys(state.sessions), ['cx']);
});
