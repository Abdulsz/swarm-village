#!/usr/bin/env node
// Swarm Village CLI
//   swarm-village start [--port N] [--detach] [--if-not-running] [--no-open]
//   swarm-village stop [--port N]
//   swarm-village status [--port N]
//   swarm-village install [--agent claude] [--marketplace owner/repo | path] [--keep-hooks]
//   swarm-village install --agent codex [--codex-file path] [--port N] [--dry-run]
//   swarm-village uninstall [--agent claude | codex] [--dry-run]
//   swarm-village install-codex [--codex-file path] [--port N] [--dry-run]
//   swarm-village uninstall-codex [--codex-file path] [--dry-run]
//   swarm-village hook-session-start [--port N]     (run by the plugin's SessionStart hook)
//   swarm-village install-hooks [--user | --project] [--port N] [--dry-run]
//   swarm-village uninstall-hooks [--user | --project] [--dry-run]
//   swarm-village simulate [N] [--loop] [--port N]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const HOME = process.env.SWARM_VILLAGE_HOME || path.join(os.homedir(), '.swarm-village');
// SessionStart only accepts command hooks, so settings-file installs skip it; the server
// creates sessions from their first event. The plugin runs hook-session-start instead.
const HOOK_EVENTS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd'];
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

const MARKETPLACE = 'Abdulsz/swarm-village';

// Spawn the server detached with logs in HOME. Returns once it answers, or false.
async function launch() {
  const env = { ...process.env, SWARM_VILLAGE_PORT: String(port), SWARM_VILLAGE_HOME: HOME };
  fs.mkdirSync(HOME, { recursive: true });
  const log = fs.openSync(path.join(HOME, 'server.log'), 'a');
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], { env, detached: true, stdio: ['ignore', log, log], windowsHide: true });
  child.unref();
  fs.writeFileSync(pidFile(), String(child.pid));
  for (let i = 0; i < 40; i++) { if (await health()) return true; await new Promise((r) => setTimeout(r, 100)); }
  return false;
}

async function stopRunning(h) {
  try { process.kill(h.pid); } catch { return false; }
  for (let i = 0; i < 30 && (await health()); i++) await new Promise((r) => setTimeout(r, 100));
  return !(await health());
}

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

// The plugin's SessionStart hook. Whatever this prints on stdout becomes context for
// the model, so it prints nothing and always exits 0: a dashboard must never get in
// the way of a session.
async function hookSessionStart() {
  const body = await readStdin();
  try {
    let h = await health();
    // A plugin update leaves the old server running old code from a directory that
    // Claude Code deletes later. Replace it with this version.
    if (h && h.version !== PKG.version && await stopRunning(h)) h = null;
    if (!h && process.env.SWARM_VILLAGE_NO_START !== '1') {
      h = await launch();
      // Show the village once, the first time it ever starts; later use `start` or the bookmark.
      const marker = path.join(HOME, 'opened');
      if (h && !fs.existsSync(marker) && process.env.SWARM_VILLAGE_NO_OPEN !== '1') { fs.writeFileSync(marker, new Date().toISOString()); openBrowser(base); }
    }
    if (h && body.trim().startsWith('{')) {
      await fetch(`${base}/hook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(1500) });
    }
  } catch {}
  // Let the event loop drain instead of process.exit(): on Windows, exiting while
  // libuv closes the stdin pipe can abort Node with exit code 127.
  process.stdin.destroy();
  process.exitCode = 0;
}

// Install or update the Claude Code plugin; fall back to settings-file hooks without the claude CLI.
function install() {
  const source = val('--marketplace') || MARKETPLACE;
  // npm installs claude as a .cmd shim on Windows, which needs a shell; quote every argument.
  const win = process.platform === 'win32';
  const claude = (args, opts) => (win ? spawnSync(['claude', ...args.map((a) => `"${a}"`)].join(' '), { shell: true, ...opts }) : spawnSync('claude', args, opts));
  const run = (args) => claude(args, { stdio: 'inherit' });
  const probe = claude(['--version'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    console.log(c.dim('Claude Code CLI not found. Installing settings-file hooks instead.'));
    return installHooks();
  }
  if (!source || /["'`$%^&|;<>\n\r]/.test(source)) fail(`Invalid marketplace: ${source}`);
  // `marketplace add` and `install` leave existing copies at their old version, so look first.
  const list = (args) => { try { const v = JSON.parse(claude([...args, '--json'], { encoding: 'utf8' }).stdout); return Array.isArray(v) ? v : []; } catch { return []; } };
  const PLUGIN = 'swarm-village@swarm-village';
  const existing = list(['plugin', 'list']).find((p) => p?.id === PLUGIN && p.scope === 'user');
  const known = list(['plugin', 'marketplace', 'list']).some((m) => m?.name === 'swarm-village');
  const steps = [
    ['plugin', 'marketplace', 'add', source],
    ...(known ? [['plugin', 'marketplace', 'update', 'swarm-village']] : []),
    existing ? ['plugin', 'update', PLUGIN, '--scope', 'user'] : ['plugin', 'install', PLUGIN],
  ];
  if (!steps.every((args) => run(args).status === 0)) {
    fail(existing ? 'Plugin update failed. Your installed version still works.' : 'Plugin install failed. You can still use: npx swarm-village install-hooks');
  }
  if (existing?.enabled === false) console.log(`The plugin is turned off. Turn it on with: claude plugin enable ${PLUGIN}`);
  else if (existing) console.log(`${c.green('✔')} The Swarm Village plugin is up to date. Restart open Claude Code sessions to use it.`);
  else console.log(`${c.green('✔')} Installed the Swarm Village plugin. New Claude Code sessions start the village automatically.`);
  // Plugin hooks are not deduplicated against settings-file hooks: remove the old ones.
  if (!has('--keep-hooks')) {
    const file = settingsPath();
    const { data, existed } = readSettings(file);
    const removed = data.hooks ? stripOurs(data.hooks) : 0;
    if (removed) {
      if (Object.keys(data.hooks).length === 0) delete data.hooks;
      const backup = writeSettings(file, data, existed);
      console.log(`${c.green('✔')} Removed ${removed} older Swarm Village hook entries from ${file}` + (backup ? c.dim(` (backup: ${backup})`) : ''));
    }
  }
  console.log(`  Open the village any time at ${c.bold(base)}`);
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
    if (!(await launch())) fail(`Server did not start. See ${path.join(HOME, 'server.log')}`);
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
function stripOurs(hooks, { matches = isOurs, preserveEmpty = false } = {}) {
  let removed = 0;
  for (const ev of Object.keys(hooks)) {
    if (!Array.isArray(hooks[ev]) || (preserveEmpty && !hooks[ev].length)) continue;
    hooks[ev] = hooks[ev].flatMap((group) => {
      if (!group || !Array.isArray(group.hooks)) return [group];
      const kept = group.hooks.filter((h) => !matches(h));
      removed += group.hooks.length - kept.length;
      if (!kept.length && (!preserveEmpty || group.hooks.length)) return [];
      return [kept.length === group.hooks.length ? group : { ...group, hooks: kept }];
    });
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

// ---------------------------------------------------------------- Codex command hooks
const CODEX_EVENTS = ['SessionStart', 'PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop', 'Stop'];

function codexPath() {
  if (has('--codex-file')) {
    if (!val('--codex-file') || val('--codex-file').startsWith('--')) fail('Expected a path after --codex-file.');
    return path.resolve(val('--codex-file'));
  }
  return path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'hooks.json');
}

const quoteSh = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
// PowerShell also treats the curly quotes U+2018..U+201B as single quotes: double them too.
const quotePowerShell = (s) => "'" + s.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&') + "'";

function codexCommands(node, script, port, windows) {
  const args = `--source codex --port ${port}`;
  if (windows) {
    const command = `& ${quotePowerShell(node)} ${quotePowerShell(script)} ${args}`;
    return { command, commandWindows: command };
  }
  return { command: `${quoteSh(node)} ${quoteSh(script)} ${args}` };
}

function isCodexHook(h) {
  return h?.type === 'command' && [h.command, h.commandWindows].some((s) =>
    typeof s === 'string' && s.includes('swarm-hook.mjs') && s.includes('--source codex'));
}

function updateCodexHooks(remove) {
  const file = codexPath();
  const { data, existed } = readSettings(file);
  if (data.hooks === null) fail(`Refusing to edit ${file}: "hooks" is not an object.`);
  const before = remove ? null : structuredClone(data);
  const hooks = data.hooks || {};
  const removed = stripOurs(hooks, { matches: isCodexHook, preserveEmpty: true });
  if (remove) {
    if (!removed) { console.log(`No Swarm Village Codex hooks found in ${file} — nothing to remove.`); return; }
    if (!Object.keys(hooks).length) delete data.hooks;
  } else {
    data.hooks = hooks;
    const script = path.join(ROOT, 'scripts', 'swarm-hook.mjs');
    const commands = codexCommands(process.execPath, script, port, process.platform === 'win32');
    for (const ev of CODEX_EVENTS) {
      if (hooks[ev] !== undefined && !Array.isArray(hooks[ev])) fail(`Refusing to edit ${file}: hooks.${ev} is not an array.`);
      const handler = { type: 'command', ...commands, timeout: ev === 'SessionStart' ? 30 : 15 };
      (hooks[ev] ??= []).push({ hooks: [handler] });
    }
    if (isDeepStrictEqual(data, before)) {
      console.log(`Codex hooks already installed — nothing to change in ${file}.`);
      if (has('--dry-run')) console.log(JSON.stringify(data, null, 2));
      return;
    }
  }
  if (has('--dry-run')) { console.log(`Would write ${file}:\n` + JSON.stringify(data, null, 2)); return; }
  const backup = writeSettings(file, data, existed);
  console.log(remove
    ? `Removed ${removed} Swarm Village Codex hook entries from ${c.bold(file)}`
    : `Installed Swarm Village Codex hooks in ${c.bold(file)}`);
  if (backup) console.log(c.dim(`  Backup: ${backup}`));
  if (!remove) {
    console.log('Codex skips new or changed hooks until you trust them: open Codex, run /hooks, review and trust the Swarm Village hooks (Desktop app: Settings > Hooks). Re-trust after reinstalling or moving this package.');
    console.log('SessionStart starts the village in the background (set SWARM_VILLAGE_NO_START=1 to disable). If the village is not running, hooks do nothing and Codex continues normally.');
  }
}
const installCodex = () => updateCodexHooks(false);
const uninstallCodex = () => updateCodexHooks(true);

async function status() {
  const h = await health();
  console.log(`${c.gold('Swarm Village')} ${c.dim('v' + PKG.version)}`);
  console.log(`  Server  ${h ? c.green('running') + ` at ${base} ${c.dim(`(pid ${h.pid}, ${h.agents} agents)`)}` : c.dim(`not running on port ${port}`)}`);
  const cfg = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  for (const [label, file, matches] of [
    ['User hooks', path.join(cfg, 'settings.json'), isOurs],
    ['Project hooks', path.resolve('.claude', 'settings.json'), isOurs],
    ['Codex hooks', codexPath(), isCodexHook],
  ]) {
    let n = 0, urls = new Set();
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const groups of Object.values(s.hooks || {})) {
        if (!Array.isArray(groups)) continue;
        for (const group of groups) {
          if (!Array.isArray(group?.hooks)) continue;
          for (const hk of group.hooks) {
            if (!matches(hk)) continue;
            n++;
            if (hk.type === 'http') urls.add(hk.url);
          }
        }
      }
    } catch {}
    const destinations = urls.size ? c.dim(` → ${[...urls].join(', ')}`) : '';
    console.log(`  ${label.padEnd(13)} ${n ? c.green(`${n} installed`) + destinations : c.dim('none')}  ${c.dim(file)}`);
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

  ${c.gold('install')}           Install or update the Claude Code plugin (recommended)
      --agent NAME         claude (default) or codex
      --marketplace SRC    Marketplace repo or path (default ${MARKETPLACE})
      --keep-hooks         Leave older settings-file hooks in place
  ${c.gold('uninstall')}         Remove settings-file hooks for --agent claude (default) or codex
  ${c.gold('install-codex')}     Install Codex CLI hooks (same as install --agent codex)
  ${c.gold('uninstall-codex')}   Remove Codex CLI hooks (same as uninstall --agent codex)
      --codex-file PATH    Override $CODEX_HOME/hooks.json (default ~/.codex/hooks.json)
      --port N             Port the hooks report to (default 4747)
      --dry-run            Preview the Codex hooks file without writing
  ${c.gold('install-hooks')}     Add the Claude Code hooks to settings instead (user settings by default)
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
  npx swarm-village install
  npx swarm-village start
`);
}

if (has('--version') || cmd === 'version') { console.log(PKG.version); process.exit(0); }
if (has('--help') || has('-h')) { help(); process.exit(0); }
const agent = has('--agent') ? val('--agent') : 'claude';
if (agent !== 'claude' && agent !== 'codex') fail(`Unknown --agent value: ${agent || '(missing)'}. Expected claude or codex.`);
const commands = {
  start, stop, status, simulate, help,
  install: agent === 'codex' ? installCodex : install,
  uninstall: agent === 'codex' ? uninstallCodex : uninstallHooks,
  'install-codex': installCodex, 'uninstall-codex': uninstallCodex,
  'hook-session-start': hookSessionStart, 'install-hooks': installHooks, 'uninstall-hooks': uninstallHooks,
  '--help': help, '-h': help,
};
const fn = commands[cmd];
if (!fn) { console.error(c.red(`Unknown command: ${cmd}`)); help(); process.exit(1); }
await fn();
