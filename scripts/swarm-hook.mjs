#!/usr/bin/env node
import http from 'node:http';
// A hook's stdout can become model context. Never echo a reply or a diagnostic.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalize, SOURCES } from '../server/adapters.mjs';

function readStdin(limit = 4_000_000, wait = 2000) {
  if (process.stdin.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    let size = 0; const chunks = [];
    const done = () => {
      clearTimeout(timer);
      process.stdin.removeAllListeners('data');
      process.stdin.pause();
      resolve(size > limit ? '' : Buffer.concat(chunks).toString('utf8'));
    };
    const timer = setTimeout(done, wait);
    process.stdin.on('data', (c) => { size += c.length; if (size <= limit) chunks.push(c); });
    process.stdin.on('end', done).on('error', done);
  });
}

// Plain node:http with a private agent: unlike fetch/globalAgent it never goes through
// HTTP(S)_PROXY / NODE_USE_ENV_PROXY, so events can only reach 127.0.0.1.
function local(port, method, pathname, body) {
  return new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1', port, method, path: pathname, agent: new http.Agent({ keepAlive: false }), timeout: 800,
      headers: body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {},
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (text.length < 4096) text += c; });
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, text }));
      res.on('error', () => resolve({ ok: false, text: '' }));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ ok: false, text: '' }));
    req.end(body);
  });
}

async function healthy(port) {
  const r = await local(port, 'GET', '/api/health');
  try { return r.ok && JSON.parse(r.text)?.app === 'swarm-village'; } catch { return false; }
}

// Windows: a child inherits every open pipe of its parents, even with its own stdio set. A
// village started that way holds Codex's pipes open, so Codex waits for the hook until its
// timeout and then kills the village. Start-Process (ShellExecute) passes no handles on, so
// use it to run this script again with --launch, which starts the village from there.
function relaunchClean(port) {
  const quoted = `"${fileURLToPath(import.meta.url)}" --launch --port ${port}`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Start-Process -WindowStyle Hidden -FilePath $env:SWARM_LAUNCH_NODE -ArgumentList $env:SWARM_LAUNCH_ARGS'], {
    env: { ...process.env, SWARM_LAUNCH_NODE: process.execPath, SWARM_LAUNCH_ARGS: quoted }, stdio: 'ignore', windowsHide: true,
  });
  child.on('error', () => {});
}

async function launch(port, clean = process.platform !== 'win32') {
  if (!clean) { relaunchClean(port); return waitHealthy(port, 8000); }
  const home = process.env.SWARM_VILLAGE_HOME || path.join(os.homedir(), '.swarm-village');
  const env = { ...process.env, SWARM_VILLAGE_PORT: String(port), SWARM_VILLAGE_HOME: home };
  const server = fileURLToPath(new URL('../server/server.mjs', import.meta.url));
  fs.mkdirSync(home, { recursive: true });
  const log = fs.openSync(path.join(home, 'server.log'), 'a');
  try {
    const child = spawn(process.execPath, [server], { env, detached: true, stdio: ['ignore', log, log], windowsHide: true });
    child.on('error', () => {});
    child.unref();
    if (!child.pid) return false;
    fs.writeFileSync(path.join(home, `server-${port}.pid`), String(child.pid));
  } finally { fs.closeSync(log); }
  return waitHealthy(port, 4000);
}

async function waitHealthy(port, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await healthy(port)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

async function forward(argv) {
  const arg = (flag, fallback) => {
    const i = argv.indexOf(flag);
    return i < 0 ? fallback : argv[i + 1];
  };
  const source = arg('--source');
  const port = Number(arg('--port', process.env.SWARM_VILLAGE_PORT ?? 4747));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return;
  if (argv.includes('--launch')) { await launch(port, true); return; }
  if (!SOURCES.includes(source)) return;

  const event = normalize(source, JSON.parse(await readStdin()));
  if (!event) return;
  if (event.hook_event_name === 'SessionStart' && process.env.SWARM_VILLAGE_NO_START !== '1' && !(await healthy(port))) {
    if (!(await launch(port))) return;
  }
  await local(port, 'POST', '/hook', JSON.stringify(event));
}

try {
  await forward(process.argv.slice(2));
} catch {
  // An invalid event or an unavailable village must never interrupt the session.
} finally {
  // Let libuv finish closing the stdin pipe on Windows.
  process.stdin.destroy();
  process.exitCode = 0;
}
