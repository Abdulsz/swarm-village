#!/usr/bin/env node
// Swarm Village CLI
//   swarm-village start [--port N] [--detach] [--if-not-running] [--no-open]
//   swarm-village stop [--port N]
//   swarm-village status [--port N]
//   swarm-village install-hooks [--user | --project] [--port N] [--dry-run]
//   swarm-village uninstall-hooks [--user | --project] [--dry-run]
//   swarm-village simulate [N] [--loop] [--port N]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const HOME = process.env.SWARM_VILLAGE_HOME || path.join(os.homedir(), '.swarm-village');
const HOOK_EVENTS = ['SessionStart', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'Stop'];
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure']);
// Our hook entries are recognised by their URL, so uninstall removes only what we added.
const OUR_URL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/hook$/;

// ---------------------------------------------------------------- args
const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'help';
const has = (f) => argv.includes(f);
const val = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const port = Number(val('--port') || process.env.SWARM_VILLAGE_PORT || 4747);
if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`Invalid port: ${val('--port')}`);
const base = `http://127.0.0.1:${port}`;

const c = process.stdout.isTTY && !process.env.NO_COLOR
  ? { gold: (s) => `\x1b[33m${s}\x1b[0m`, green: (s) => `\x1b[32m${s}\x1b[0m`, red: (s) => `\x1b[31m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m`, bold: (s) => `\x1b[1m${s}\x1b[0m` }
  : { gold: String, green: String, red: String, dim: String, bold: String };
function fail(msg) { console.error(c.red('✖ ') + msg); process.exit(1); }

// ---------------------------------------------------------------- server helpers
async function health() {
  try {
    const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return null;
    const j = await r.json();
    return j?.app === 'swarm-village' ? j : null;
  } catch { return null; }
}
const pidFile = () => path.join(HOME, `server-${port}.pid`);
function openBrowser(url) {
  const [bin, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(bin, args, { stdio: 'ignore', detached: true }).unref(); } catch {}
}

async function start() {
  const running = await health();
  if (running) {
    if (!has('--if-not-running')) console.log(`${c.gold('Swarm Village')} is already running at ${base} ${c.dim(`(pid ${running.pid})`)}`);
    if (!has('--no-open') && !has('--if-not-running')) openBrowser(base);
    return;
  }
  const env = { ...process.env, SWARM_VILLAGE_PORT: String(port), SWARM_VILLAGE_HOME: HOME };
  const server = path.join(ROOT, 'server', 'server.mjs');
  if (has('--detach')) {
    fs.mkdirSync(HOME, { recursive: true });
    const log = fs.openSync(path.join(HOME, 'server.log'), 'a');
    const child = spawn(process.execPath, [server], { env, detached: true, stdio: ['ignore', log, log], windowsHide: true });
    child.unref();
    fs.writeFileSync(pidFile(), String(child.pid));
    for (let i = 0; i < 40 && !(await health()); i++) await new Promise((r) => setTimeout(r, 100));
    if (!(await health())) fail(`Server did not start. See ${path.join(HOME, 'server.log')}`);
    if (!has('--if-not-running')) console.log(`${c.green('✔')} Swarm Village running in the background at ${c.bold(base)}`);
    if (!has('--no-open') && !has('--if-not-running')) openBrowser(base);
    return;
  }
  console.log(`${c.gold('Swarm Village')} ${c.dim('v' + PKG.version)} — ${c.bold(base)}  ${c.dim('(Ctrl+C to stop)')}`);
  const child = spawn(process.execPath, [server], { env, stdio: 'inherit' });
  if (!has('--no-open')) {
    (async () => { for (let i = 0; i < 40 && !(await health()); i++) await new Promise((r) => setTimeout(r, 100)); if (await health()) openBrowser(base); })();
  }
  const stopChild = () => child.kill();
  process.on('SIGINT', stopChild); process.on('SIGTERM', stopChild);
  child.on('exit', (code) => process.exit(code ?? 0));
}

async function stop() {
  const h = await health();
  if (!h) { console.log(`Nothing running on port ${port}.`); try { fs.unlinkSync(pidFile()); } catch {} return; }
  try { process.kill(h.pid); } catch (e) { fail(`Could not stop pid ${h.pid}: ${e.message}`); }
  for (let i = 0; i < 30 && (await health()); i++) await new Promise((r) => setTimeout(r, 100));
  try { fs.unlinkSync(pidFile()); } catch {}
  console.log(`${c.green('✔')} Stopped Swarm Village on port ${port}.`);
}

// ---------------------------------------------------------------- settings files
function settingsPath() {
  if (val('--settings')) return path.resolve(val('--settings')); // explicit file (used by tests)
  if (has('--project')) return path.resolve('.claude', 'settings.json');
  const cfg = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(cfg, 'settings.json');
}
function readSettings(file) {
  if (!fs.existsSync(file)) return { data: {}, existed: false };
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.trim()) return { data: {}, existed: true };
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not a JSON object');
    if (data.hooks !== undefined && (typeof data.hooks !== 'object' || Array.isArray(data.hooks))) throw new Error('"hooks" is not an object');
    return { data, existed: true };
  } catch (e) {
    fail(`Refusing to edit ${file}: it isn't valid JSON (${e.message}). Fix it by hand, then run this again.`);
  }
}
function writeSettings(file, data, existed) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup = null;
  if (existed) {
    backup = `${file}.swarm-village-${new Date().toISOString().replace(/[:.]/g, '-')}.bak`;
    fs.copyFileSync(file, backup);
  }
  const tmp = `${file}.swarm-village.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file); // atomic replace
  return backup;
}
const isOurs = (h) => h && h.type === 'http' && typeof h.url === 'string' && OUR_URL.test(h.url);

// Remove our entries; returns how many were removed. Leaves everything else untouched.
function stripOurs(hooks) {
  let removed = 0;
  for (const ev of Object.keys(hooks)) {
    if (!Array.isArray(hooks[ev])) continue;
    hooks[ev] = hooks[ev].map((group) => {
      if (!group || !Array.isArray(group.hooks)) return group;
      const kept = group.hooks.filter((h) => !isOurs(h));
      removed += group.hooks.length - kept.length;
      return kept.length === group.hooks.length ? group : { ...group, hooks: kept };
    }).filter((group) => !(group && Array.isArray(group.hooks) && group.hooks.length === 0));
    if (hooks[ev].length === 0) delete hooks[ev];
  }
  return removed;
}

function installHooks() {
  const file = settingsPath();
  const { data, existed } = readSettings(file);
  const before = JSON.stringify(data);
  const hooks = data.hooks || {};
  const url = `http://127.0.0.1:${port}/hook`;
  stripOurs(hooks); // replace any previous install (e.g. on another port) instead of duplicating
  for (const ev of HOOK_EVENTS) {
    const entry = { type: 'http', url, timeout: 2 };
    (hooks[ev] ||= []).push(TOOL_EVENTS.has(ev) ? { matcher: '*', hooks: [entry] } : { hooks: [entry] });
  }
  data.hooks = hooks;
  if (JSON.stringify(data) === before) { console.log(`${c.green('✔')} Hooks already installed in ${file} — nothing to change.`); return; }
  if (has('--dry-run')) { console.log(`Would write ${file}:\n` + JSON.stringify({ hooks: data.hooks }, null, 2)); return; }
  const backup = writeSettings(file, data, existed);
  console.log(`${c.green('✔')} Added Swarm Village hooks (${HOOK_EVENTS.length} events → ${url}) to ${c.bold(file)}`);
  if (backup) console.log(c.dim(`  Backup: ${backup}`));
  console.log(c.dim('  New Claude Code sessions report to the village while it is running; when it is off they carry on normally.'));
  console.log(`  Next: ${c.gold('npx swarm-village start')}`);
}

function uninstallHooks() {
  const file = settingsPath();
  if (!fs.existsSync(file)) { console.log(`No settings file at ${file} — nothing to remove.`); return; }
  const { data, existed } = readSettings(file);
  if (!data.hooks) { console.log(`No hooks in ${file} — nothing to remove.`); return; }
  const removed = stripOurs(data.hooks);
  if (!removed) { console.log(`No Swarm Village hooks found in ${file}.`); return; }
  if (Object.keys(data.hooks).length === 0) delete data.hooks;
  if (has('--dry-run')) { console.log(`Would remove ${removed} hook entries from ${file}.`); return; }
  const backup = writeSettings(file, data, existed);
  console.log(`${c.green('✔')} Removed ${removed} Swarm Village hook entries from ${c.bold(file)}`);
  if (backup) console.log(c.dim(`  Backup: ${backup}`));
}

async function status() {
  const h = await health();
  console.log(`${c.gold('Swarm Village')} ${c.dim('v' + PKG.version)}`);
  console.log(`  Server  ${h ? c.green('running') + ` at ${base} ${c.dim(`(pid ${h.pid}, ${h.agents} agents)`)}` : c.dim(`not running on port ${port}`)}`);
  const cfg = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  for (const [label, file] of [['User hooks', path.join(cfg, 'settings.json')], ['Project hooks', path.resolve('.claude', 'settings.json')]]) {
    let n = 0, urls = new Set();
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const groups of Object.values(s.hooks || {})) for (const g of groups || []) for (const hk of g?.hooks || []) if (isOurs(hk)) { n++; urls.add(hk.url); }
    } catch {}
    console.log(`  ${label.padEnd(13)} ${n ? c.green(`${n} installed`) + c.dim(` → ${[...urls].join(', ')}`) : c.dim('none')}  ${c.dim(file)}`);
  }
}

function simulate() {
  const rest = argv.slice(1).filter((a, i, all) => a !== '--port' && all[i - 1] !== '--port');
  const child = spawn(process.execPath, [path.join(ROOT, 'tools', 'simulate.mjs'), ...rest], { env: { ...process.env, SWARM_VILLAGE_PORT: String(port) }, stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 0));
}

function help() {
  console.log(`${c.gold('Swarm Village')} ${c.dim('v' + PKG.version)} — watch your coding agents work as a living fantasy village.

${c.bold('Usage')}  npx swarm-village <command> [options]

  ${c.gold('install-hooks')}     Add the Claude Code hooks (user settings by default)
      --project            Write to ./.claude/settings.json instead
      --port N             Port the hooks report to (default 4747)
      --dry-run            Show what would change
  ${c.gold('uninstall-hooks')}   Remove only the hooks this tool added
  ${c.gold('start')}             Start the village and open it in your browser
      --detach             Run in the background (logs in ~/.swarm-village)
      --if-not-running     Do nothing if it's already up
      --no-open            Don't open a browser
  ${c.gold('stop')}              Stop a background village
  ${c.gold('status')}            Show whether the server runs and where hooks are installed
  ${c.gold('simulate')} [N]      Send fake agent traffic (add --loop to keep going)

Quick start:
  npx swarm-village install-hooks
  npx swarm-village start
`);
}

const commands = { start, stop, status, simulate, help, 'install-hooks': installHooks, 'uninstall-hooks': uninstallHooks, '--help': help, '-h': help };
if (has('--version') || cmd === 'version') { console.log(PKG.version); process.exit(0); }
if (has('--help') || has('-h')) { help(); process.exit(0); }
const fn = commands[cmd];
if (!fn) { console.error(c.red(`Unknown command: ${cmd}`)); help(); process.exit(1); }
await fn();
