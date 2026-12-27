// Swarm Village server
// - Receives Claude Code hook events (type: "http") at POST /hook
// - Keeps a live model of sessions + subagents
// - Broadcasts changes to the browser over WebSocket (/ws)
// - Delivers "whispers" (user-added context) to a subagent via the hook reply's additionalContext
import { relayUrl, legacySupabaseNotice, contentPolicy, captchaSiteKey } from './multiplayer-config.mjs';
import { vendorFile, PIXI_PATH } from './vendor.mjs';
import { linkedWorktree } from './worktree.mjs';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
// User data lives outside the package (an npx install is a read-only cache).
const DATA = process.env.SWARM_VILLAGE_HOME || path.join(os.homedir(), '.swarm-village');
const PREFS_FILE = path.join(DATA, 'prefs.json');
const LEGACY_PREFS = path.join(ROOT, 'data', 'prefs.json');
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } })();
const PIXI = vendorFile(ROOT, ...PIXI_PATH);
// Multiplayer goes through the relay (relay/CONTRACT.md). The page never learns its address or any
// Supabase setting: it calls /relay/... here, and this server forwards those calls.
// An invalid value stops startup rather than silently dropping a feature.
const RELAY = relayUrl(process.env, { allowLoopback: true });
const legacy = legacySupabaseNotice();
if (legacy) console.warn(legacy);
const multiplayer = RELAY ? { relay: '/relay', relayId: crypto.createHash('sha256').update(RELAY).digest('hex').slice(0, 16) } : null;
if (multiplayer) {
  // A public value.
  const captcha = captchaSiteKey();
  if (captcha) multiplayer.captchaSiteKey = captcha;
}
// What the page learns at boot. The public static site ships its own /config.json with mode 'web'.
const CLIENT_CONFIG = { mode: 'local', ...multiplayer };
const PORT = Number(process.env.SWARM_VILLAGE_PORT || 4747);
const CSP = contentPolicy(PORT, multiplayer);
const HOST = '127.0.0.1';

const HEROES = ['paladin', 'ranger', 'alchemist', 'engineer', 'wizard', 'smith', 'scout', 'bard', 'monk',
  'druid', 'valkyrie', 'captain', 'viking', 'sorceress', 'rogue', 'cleric', 'cartographer', 'astronomer'];
// sensible default heroes per agent type (cycled for variety)
const TYPE_HEROES = [
  [/explore|search|scout|find/i, ['scout', 'ranger', 'cartographer', 'rogue']],
  [/plan|architect|design/i, ['wizard', 'astronomer', 'sorceress']],
  [/review|audit|security|test|qa/i, ['cleric', 'paladin', 'monk']],
  [/web|research|fetch|docs/i, ['captain', 'bard', 'cartographer']],
  [/build|deploy|devops|ci/i, ['engineer', 'smith', 'viking']],
];
const NAMES = ['Aldric', 'Brina', 'Cedric', 'Dara', 'Eamon', 'Freya', 'Garrick', 'Hilde', 'Ivo', 'Juna', 'Kael', 'Lyra', 'Magnus', 'Nyra',
  'Orin', 'Petra', 'Quill', 'Rowan', 'Sable', 'Torin', 'Ulla', 'Vesper', 'Wren', 'Yara', 'Zane', 'Bram', 'Calla', 'Doran', 'Elsa', 'Finn',
  'Greta', 'Hale', 'Isolde', 'Jory', 'Kira', 'Leif', 'Mira', 'Niall', 'Oona', 'Perrin'];
const hash = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
let nameCursor = 0;

// ---------- state ----------
// Null-prototype maps: ids/types come straight from hook payloads, so keys like
// "__proto__", "constructor" or "toString" must not hit Object.prototype.
const dict = () => Object.create(null);
const state = {
  sessions: dict(),   // session_id -> { id, cwd, startedAt, lastSeen, currentTool, toolCount }
  agents: dict(),     // agent_id -> agent
};
const pendingLaunches = dict(); // session_id -> [{ toolUseId, subagentType, description, prompt, model, parentId, background, at }]
let prefs = { typeAvatars: dict() };
try {
  const saved = JSON.parse(fs.readFileSync(fs.existsSync(PREFS_FILE) ? PREFS_FILE : LEGACY_PREFS, 'utf8'));
  for (const [k, v] of Object.entries(saved?.typeAvatars || {})) if (HEROES.includes(v)) prefs.typeAvatars[k] = v;
} catch {}
const savePrefs = () => { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(PREFS_FILE, JSON.stringify(prefs, null, 2)); };

const typeCursor = dict();
const GENERAL = ['paladin', 'valkyrie', 'engineer', 'alchemist', 'smith', 'druid', 'viking', 'sorceress', 'bard', 'monk'];
function pickAvatar(type = '') {
  if (prefs.typeAvatars[type] && HEROES.includes(prefs.typeAvatars[type])) return prefs.typeAvatars[type];
  const pool = TYPE_HEROES.find(([re]) => re.test(type))?.[1] || GENERAL;
  const i = (typeCursor[type] = (typeCursor[type] ?? hash(type)) + 1);
  return pool[i % pool.length];
}
function pickName(id) {
  const used = new Set(Object.values(state.agents).filter((a) => a.status !== 'done').map((a) => a.name));
  for (let k = 0; k < NAMES.length; k++) { const n = NAMES[(hash(id) + k + nameCursor) % NAMES.length]; if (!used.has(n)) { nameCursor++; return n; } }
  return NAMES[hash(id) % NAMES.length];
}

const now = () => Date.now();
const trunc = (s, n) => (s == null ? '' : String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));
// coerce an untrusted payload value to a bounded string (objects/arrays -> '')
// bidi override/isolate controls are stripped so a description can't visually reorder the HUD
const str = (v, n = 200) => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? trunc(String(v).replace(/[\u202A-\u202E\u2066-\u2069]/g, ''), n) : '');
const MAX_AGENTS_DONE = 300;          // finished agents kept in memory (oldest pruned)
const MAX_SESSIONS = 100;             // sessions kept (least recently seen, agent-less ones pruned)
const MAX_PENDING_WHISPERS = 20;      // undelivered whispers per agent
const PENDING_LAUNCH_TTL = 10 * 60e3; // Agent launches that never produced a SubagentStart
// A crashed or killed Claude Code never sends SubagentStop. An agent is presumed gone once
// neither it nor its session has sent anything for this long (a long single command in a
// busy session keeps the session alive, so it is not swept).
const STALE_AGENT_MS = Number(process.env.SWARM_VILLAGE_STALE_MS) || 60 * 60e3;

// When a subagent ends by handing its report back through a tool call, the stop
// event carries no final text. Recover the report from the end of its transcript.
function finalReport(path) {
  try {
    // Only local transcript files: skip UNC/network paths (a sync SMB lookup can block
    // the event loop for seconds) and read just the tail so huge transcripts stay cheap.
    if (typeof path !== 'string' || !/\.jsonl$/i.test(path) || /^[\\/]{2}/.test(path) || !fs.existsSync(path)) return '';
    const TAIL = 512 * 1024;
    const fd = fs.openSync(path, 'r');
    let text;
    try {
      const size = fs.fstatSync(fd).size, start = Math.max(0, size - TAIL);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
      if (start > 0) text = text.slice(text.indexOf('\n') + 1); // drop the partial first line
    } finally { fs.closeSync(fd); }
    const lines = text.trim().split('\n');
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) {
      let rec; try { rec = JSON.parse(lines[i]); } catch { continue; }
      const content = rec?.message?.role === 'assistant' ? rec.message.content : null;
      if (!Array.isArray(content)) continue;
      for (let j = content.length - 1; j >= 0; j--) {
        const b = content[j];
        if (b.type === 'text' && b.text?.trim()) return b.text.trim();
        if (b.type === 'tool_use' && b.input) {
          const s = Object.values(b.input).filter((v) => typeof v === 'string').sort((p, q) => q.length - p.length)[0];
          if (s && s.length > 20) return s.trim();
        }
      }
    }
  } catch {}
  return '';
}
const base = (p) => (p ? trunc(String(p).split(/[\\/]/).pop(), 120) : '');

function toolCategory(name = '') {
  name = String(name);
  if (/^(Read|Grep|Glob|LS|NotebookRead)$/.test(name)) return 'scout';
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return 'forge';
  if (/^(Bash|PowerShell|BashOutput|KillShell)$/.test(name)) return 'brew';
  if (/^(WebFetch|WebSearch)$/.test(name)) return 'messenger';
  if (name === 'Agent' || name === 'Task') return 'summon';
  if (name.startsWith('mcp__')) return 'trade';
  return 'tinker';
}

function summarizeTool(name, input = {}) {
  if (!input || typeof input !== 'object') input = {};
  name = String(name);
  switch (name) {
    case 'Read': case 'Edit': case 'Write': case 'MultiEdit': case 'NotebookEdit':
      return base(input.file_path || input.notebook_path);
    case 'Bash': case 'PowerShell':
      return trunc(input.description || input.command, 80);
    case 'Grep': return trunc(`/${input.pattern}/` + (input.path ? ` in ${base(input.path)}` : ''), 80);
    case 'Glob': return trunc(input.pattern, 80);
    case 'WebFetch': try { return new URL(input.url).host; } catch { return trunc(input.url, 60); }
    case 'WebSearch': return trunc(input.query, 80);
    case 'Agent': case 'Task': return trunc(input.description, 80);
    default:
      if (name.startsWith('mcp__')) return name.split('__').slice(1).join(' · ');
      return '';
  }
}

// cwd is the main session's folder: an isolated subagent reports its own worktree instead.
function ensureSession(id, cwd) {
  id = str(id, 200) || 'unknown';
  cwd = str(cwd, 1000);
  let s = state.sessions[id];
  if (!s) { s = state.sessions[id] = { id, cwd: cwd || undefined, startedAt: now(), lastSeen: now(), currentTool: null, toolCount: 0, busy: false, busySince: null }; pruneSessions(id); }
  s.lastSeen = now();
  if (cwd) s.cwd = cwd;
  return s;
}

// keep memory bounded over long uptimes
function pruneSessions(keep) {
  const ids = Object.keys(state.sessions);
  if (ids.length <= MAX_SESSIONS) return;
  const busy = new Set(Object.values(state.agents).map((a) => a.sessionId)).add(keep);
  ids.filter((id) => !busy.has(id)).sort((p, q) => state.sessions[p].lastSeen - state.sessions[q].lastSeen)
    .slice(0, ids.length - MAX_SESSIONS).forEach((id) => { delete state.sessions[id]; delete pendingLaunches[id]; });
}
// Claude Code said the session closed: forget it and its agents.
const endedSessions = new Set();
function endSession(id) {
  id = str(id, 200);
  if (!id) return;
  endedSessions.delete(id);
  endedSessions.add(id);
  if (endedSessions.size > 1000) endedSessions.delete(endedSessions.values().next().value);
  if (!state.sessions[id]) return;
  const ids = Object.values(state.agents).filter((a) => a.sessionId === id).map((a) => a.id);
  for (const agent of ids) delete state.agents[agent];
  delete state.sessions[id];
  delete pendingLaunches[id];
  broadcast({ type: 'remove', ids, sessions: [id] });
}
function pruneAgents() {
  const done = Object.values(state.agents).filter((a) => a.status === 'done');
  if (done.length <= MAX_AGENTS_DONE) return;
  const gone = done.sort((p, q) => (p.endedAt || 0) - (q.endedAt || 0)).slice(0, done.length - MAX_AGENTS_DONE).map((a) => a.id);
  for (const id of gone) delete state.agents[id];
  broadcast({ type: 'remove', ids: gone });
}
function sweepStale() {
  const cut = now() - STALE_AGENT_MS;
  let swept = false;
  for (const a of Object.values(state.agents)) {
    if (a.status === 'done' || a.lastActive > cut) continue;
    const session = state.sessions[a.sessionId];
    if (session && session.lastSeen > cut) continue;
    a.status = 'done';
    a.endedAt = now();
    a.currentTool = null;
    a.lost = true;
    if (!a.result) a.result = 'Stopped reporting. Its Claude Code session ended without saying the agent finished.';
    emitAgent(a);
    swept = true;
  }
  if (swept) pruneAgents();
}
setInterval(sweepStale, Math.min(5 * 60e3, Math.max(1000, STALE_AGENT_MS / 4))).unref();

function prunePending(sid) {
  const q = pendingLaunches[sid]; if (!q) return;
  const cut = now() - PENDING_LAUNCH_TTL;
  while (q.length && (q[0].at < cut || q.length > 200)) q.shift();
}

// what goes over the wire: the UI shows at most the last 80 actions
function publicAgent(a) { return a.log.length > 100 ? { ...a, log: a.log.slice(-100) } : a; }
const snapshot = () => ({ type: 'snapshot', state: { sessions: state.sessions, agents: Object.fromEntries(Object.entries(state.agents).map(([k, a]) => [k, publicAgent(a)])), heroes: HEROES, prefs } });

// ---------- websocket ----------
const clients = new Set();
function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const ws of clients) {
    if (ws.readyState !== 1) continue;
    // a stalled tab must not make the server buffer forever: drop it, it reconnects and gets a snapshot
    if (ws.bufferedAmount > 8 * 1024 * 1024) { ws.terminate(); clients.delete(ws); continue; }
    ws.send(data);
  }
}
const emitAgent = (a) => broadcast({ type: 'agent', agent: publicAgent(a) });
const emitSession = (s) => broadcast({ type: 'session', session: s });
const emitFx = (fx) => broadcast({ type: 'fx', ...fx });

// ---------- hook handling ----------
// Plugin hooks and older settings-file hooks are not deduplicated by Claude Code, so a
// user with both posts every event twice. Drop exact repeats seen within a few seconds.
// The key is the whole payload: a resumed subagent that stops again soon after its first
// stop sends a new event (new final message), and that one must not be dropped.
const recentEvents = new Map();
const DEDUPE_MS = 5000;
function duplicate(ev) {
  let body;
  try { body = JSON.stringify(ev); } catch { body = ''; }
  const key = str(ev.hook_event_name, 40) + '\u0000' + crypto.createHash('sha1').update(body).digest('base64');
  const t = now(), seen = recentEvents.get(key);
  if (recentEvents.size > 5000) for (const [k, at] of recentEvents) { if (t - at > DEDUPE_MS || recentEvents.size > 4000) recentEvents.delete(k); else break; }
  if (seen !== undefined && t - seen < DEDUPE_MS) return true;
  recentEvents.delete(key);
  recentEvents.set(key, t);
  return false;
}

const HOOK_EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd']);
// Events that only finish something. One arriving late must not bring a closed session back.
const CLOSING_EVENTS = new Set(['PostToolUse', 'PostToolUseFailure', 'SubagentStop', 'Stop']);
function handleHook(ev) {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return {};
  const name = ev.hook_event_name;
  if (!HOOK_EVENTS.has(name) || duplicate(ev)) return {};
  if (name === 'SessionEnd') { endSession(ev.session_id); return {}; }
  if (endedSessions.has(str(ev.session_id, 200))) {
    if (CLOSING_EVENTS.has(name)) return {};
    endedSessions.delete(str(ev.session_id, 200)); // resumed
  }
  const agentId = str(ev.agent_id, 200) || null;
  const session = ensureSession(ev.session_id, agentId ? '' : ev.cwd);
  const sid = session.id;
  const agentType = str(ev.agent_type, 120) || undefined;
  const reply = {};
  if ((name === 'SubagentStart' || name === 'SubagentStop') && !agentId) return reply;
  // Claude Code runs internal helpers (such as the one that suggests your next prompt) as
  // subagents with no agent type. Agents you launch always have a type and a queued launch,
  // so an unknown, untyped agent with nothing queued is a helper: keep it out of the town.
  if (agentId && !agentType && !state.agents[agentId] && !pendingLaunches[sid]?.length) return reply;

  if (state.agents[agentId]) trackFolder(state.agents[agentId], ev.cwd);

  // The main session is busy from your prompt (or its first action) until Claude finishes its
  // reply (Stop); in between it waits for you, and the town shows it idle with no running timer.
  if (name !== 'SessionStart' && name !== 'Stop' && !session.busy) { session.busy = true; session.busySince = now(); }

  switch (name) {
    case 'SessionStart':
      session.busy = false; session.busySince = null;
      emitSession(session);
      break;

    case 'UserPromptSubmit':
      emitSession(session);
      break;

    case 'PreToolUse': {
      const tool = str(ev.tool_name, 120);
      const input = ev.tool_input && typeof ev.tool_input === 'object' ? ev.tool_input : {};
      const entry = { id: str(ev.tool_use_id, 200), t: now(), tool, cat: toolCategory(tool), summary: summarizeTool(tool, input), status: 'running' };

      if (tool === 'Agent' || tool === 'Task') {
        prunePending(sid);
        (pendingLaunches[sid] ||= []).push({
          toolUseId: entry.id,
          subagentType: str(input.subagent_type, 120) || 'general-purpose',
          description: str(input.description, 300),
          prompt: str(input.prompt, 20000),
          model: str(input.model, 80) || null,
          background: !!input.run_in_background,
          parentId: agentId,
          at: now(),
        });
      }

      if (agentId) {
        const a = state.agents[agentId] || createAgent(sid, agentId, agentType, ev.source === 'codex', ev.cwd);
        a.currentTool = entry;
        a.toolCount++;
        a.lastActive = now();
        a.log.push(entry);
        if (a.log.length > 200) a.log.splice(0, a.log.length - 200);
        if (a.status === 'spawning') a.status = 'working';
        // deliver whispers
        const pending = a.whispers.filter((w) => !w.deliveredAt);
        if (pending.length) {
          const text = pending.map((w) => w.text).join('\n\n');
          reply.hookSpecificOutput = {
            hookEventName: 'PreToolUse',
            additionalContext:
              `[Message from the user, sent to you directly via the Swarm Village dashboard while you work]\n${text}\n[End of user message — take it into account for the rest of your task.]`,
          };
          for (const w of pending) w.deliveredAt = now();
          emitFx({ fx: 'whisper-delivered', agentId });
        }
        emitAgent(a);
        emitFx({ fx: 'tool', agentId, cat: entry.cat, tool });
      } else {
        session.currentTool = entry;
        session.toolCount++;
        emitSession(session);
        emitFx({ fx: 'tool', agentId: null, sessionId: sid, cat: entry.cat, tool });
      }
      break;
    }

    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const failed = name === 'PostToolUseFailure';
      const target = agentId ? state.agents[agentId] : session;
      if (target) {
        const list = agentId ? target.log : [];
        const tuid = str(ev.tool_use_id, 200);
        const entry = list.findLast((e) => e.id === tuid) || (target.currentTool?.id === tuid ? target.currentTool : null);
        if (entry) { entry.status = failed ? 'error' : 'ok'; entry.ms = now() - entry.t; if (failed) entry.error = str(ev.error, 300); }
        if (agentId) target.lastActive = now();
        if (target.currentTool?.id === tuid) target.currentTool = null;
        if (agentId) emitAgent(target); else emitSession(target);
        if (failed) emitFx({ fx: 'error', agentId });
      }
      // Agent tool finished in a parent: attach result to the child
      // a launch that failed never produces a SubagentStart: drop it so it can't be
      // mis-attributed to the next agent of the same type
      if ((ev.tool_name === 'Agent' || ev.tool_name === 'Task') && failed && pendingLaunches[sid]) {
        const q = pendingLaunches[sid], i = q.findIndex((p) => p.toolUseId === str(ev.tool_use_id, 200));
        if (i >= 0) q.splice(i, 1);
      }
      // Codex never reports a failed launch, only a successful one
      else if (ev.tool_name === 'Agent' || ev.tool_name === 'Task') {
        const launch = pendingLaunches[sid]?.find((p) => p.toolUseId === str(ev.tool_use_id, 200));
        if (launch) launch.confirmed = true;
      }
      if ((ev.tool_name === 'Agent' || ev.tool_name === 'Task') && ev.tool_response && typeof ev.tool_response === 'object') {
        const r = ev.tool_response;
        const child = typeof r.agentId === 'string' && state.agents[r.agentId];
        if (child) {
          if (Number.isFinite(r.totalTokens)) child.tokens = r.totalTokens;
          if (Number.isFinite(r.totalDurationMs)) child.durationMs = r.totalDurationMs;
          if (r.resolvedModel) child.model = str(r.resolvedModel, 80);
          if (r.status === 'completed' && child.status !== 'done') { child.status = 'done'; child.endedAt = now(); child.currentTool = null; pruneAgents(); }
          emitAgent(child);
        }
      }
      break;
    }

    case 'SubagentStart': {
      const existing = state.agents[agentId];
      const a = existing || createAgent(sid, agentId, agentType, true, ev.cwd);
      // a finished agent can be resumed (SendMessage); a duplicate start must not regress a working one
      if (existing?.status === 'done') {
        a.status = 'working';
        a.endedAt = null;
        a.lastActive = now();
        a.result = '';
        delete a.lost;
        delete a.tokens;
        delete a.durationMs;
      }
      emitAgent(a);
      emitFx({ fx: 'spawn', agentId });
      break;
    }

    case 'SubagentStop': {
      const a = state.agents[agentId] || createAgent(sid, agentId, agentType, false, ev.cwd);
      a.status = 'done';
      a.endedAt = now();
      a.currentTool = null;
      a.result = trunc(str(ev.last_assistant_message, 20000) || finalReport(ev.agent_transcript_path), 4000);
      emitAgent(a);
      pruneAgents();
      emitFx({ fx: 'done', agentId });
      break;
    }

    case 'Stop':
      session.currentTool = null;
      session.busy = false; session.busySince = null;
      emitSession(session);
      break;
  }
  return reply;
}

// fallback=true (SubagentStart) may take the oldest launch of another type; agents first seen
// through a tool/stop event (e.g. after a server restart) only take an exact type match so they
// don't steal a freshly launched agent's description. Codex calls every agent "default", so
// its types never match and any of its events may take a launch.
function createAgent(sid, agentId, agentType, fallback, cwd) {
  prunePending(sid);
  const queue = pendingLaunches[sid] || [];
  let idx = queue.findIndex((p) => p.subagentType === agentType);
  if (idx < 0 && queue.length && fallback) idx = Math.max(0, queue.findIndex((p) => p.confirmed));
  const launch = idx >= 0 ? queue.splice(idx, 1)[0] : null;
  const type = agentType || launch?.subagentType || 'agent';
  const a = {
    id: agentId,
    sessionId: sid,
    parentId: launch?.parentId || null,
    type,
    description: launch?.description || '',
    prompt: launch?.prompt || '',
    model: launch?.model || null,
    background: launch?.background || false,
    status: 'spawning',
    startedAt: now(),
    lastActive: now(),
    endedAt: null,
    currentTool: null,
    toolCount: 0,
    log: [],
    result: '',
    avatar: pickAvatar(type),
    name: pickName(agentId),
    whispers: [],
  };
  state.agents[agentId] = a;
  trackFolder(a, cwd);
  return a;
}

// Display only: the branch of an agent working in a worktree of its own. Claude Code removes an
// unchanged worktree when its agent finishes, so the last known branch is kept.
function trackFolder(a, cwd) {
  cwd = str(cwd, 1000);
  if (!cwd) return;
  a.cwd = cwd;
  const own = linkedWorktree(cwd);
  if (own === undefined) return;
  const session = state.sessions[a.sessionId];
  // After a restart an agent may report before the main session does.
  if (!own && session && !session.cwd) { session.cwd = cwd; emitSession(session); }
  const isolated = own && own.root !== linkedWorktree(session?.cwd)?.root;
  a.branch = isolated ? str(own.branch, 200) : null;
}

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.json': 'application/json', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.woff2': 'font/woff2' };

// Over the limit we keep draining (and discard) instead of destroying the socket, so the
// caller can still answer — a hook must always get a reply.
function readBody(req, limit = 16_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size <= limit) chunks.push(c); });
    req.on('end', () => (size > limit ? reject(Object.assign(new Error('body too large'), { status: 413 })) : resolve(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}
const parseJson = (s) => { try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
const sendJson = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

function serveStatic(res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
}

// Only this machine's own pages may talk to us. Browsers attach Origin to every cross-site
// request (incl. no-cors form/fetch POSTs and WebSocket handshakes); Claude Code's http hooks
// send none. The Host check defeats DNS rebinding.
const LOCAL_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]);
function trusted(req) {
  if (!LOCAL_HOSTS.has(String(req.headers.host || '').toLowerCase())) return false;
  const origin = req.headers.origin;
  if (origin && !LOCAL_HOSTS.has(origin.toLowerCase().replace(/^http:\/\//, ''))) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  return true;
}

// ---------- relay proxy ----------
// The page's multiplayer calls, forwarded to the relay. Only fixed endpoints pass, with only the
// page's JSON body and its content-type and authorization headers. Nothing else from this server
// (agents, sessions, prompts, cookies) is ever added: multiplayer.js already reduced the body to
// multiplayer fields.
const RELAY_AUTH = new Set(['guest', 'password', 'signup', 'refresh', 'logout']);
const RELAY_RPC = new Set(['village_me', 'village_save', 'village_build', 'village_list', 'village_sync', 'village_say',
  'village_leave', 'village_kick', 'village_commons', 'village_match', 'village_skip', 'village_unmatch', 'village_block',
  'village_town_share', 'village_town']);
const RELAY_BODY_LIMIT = 8 * 1024;
const RELAY_REPLY_LIMIT = 1024 * 1024;
const RELAY_TIMEOUT_MS = 15_000;
const relayError = (res, status, code, message) => sendJson(res, status, { code, message });

function relayRoute(method, pathname) {
  if (pathname === '/relay/v1/health') return method === 'GET' ? 'v1/health' : 405;
  const m = /^\/relay\/v1\/(auth|rpc)\/([a-z_]{1,40})$/.exec(pathname);
  if (!m || !(m[1] === 'auth' ? RELAY_AUTH : RELAY_RPC).has(m[2])) return 404;
  return method === 'POST' ? `v1/${m[1]}/${m[2]}` : 405;
}

async function relayProxy(req, res, pathname) {
  const route = relayRoute(req.method, pathname);
  if (route === 404) return relayError(res, 404, 'not_found', 'Unknown relay endpoint.');
  if (route === 405) return relayError(res, 405, 'method_not_allowed', 'Method not allowed.');
  let body = null;
  const headers = {};
  if (req.method === 'POST') {
    // Only this server's own page may post here (trusted() has already checked Host and Origin).
    if (req.headers['sec-fetch-site'] !== 'same-origin') return relayError(res, 403, 'forbidden_origin', 'Cross-site request refused.');
    if (!/^application\/json(;|$)/i.test(String(req.headers['content-type'] || ''))) {
      return relayError(res, 415, 'unsupported_media_type', 'Send JSON.');
    }
    try { body = await readBody(req, RELAY_BODY_LIMIT); }
    catch (e) { return e.status === 413 ? relayError(res, 413, 'payload_too_large', 'Request too large.') : relayError(res, 400, 'bad_request', 'Bad request.'); }
    if (!parseJson(body)) return relayError(res, 400, 'bad_request', 'Send a JSON object.');
    headers['content-type'] = 'application/json';
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && /^Bearer [\w.~+/-]+=*$/.test(auth) && auth.length <= 4096) headers.authorization = auth;
    headers['content-length'] = Buffer.byteLength(body);
  }
  if (!RELAY) return relayError(res, 503, 'not_configured', 'Multiplayer relay is not configured. Set SWARM_RELAY_URL.');
  const target = new URL(route, RELAY + '/');
  const transport = target.protocol === 'https:' ? https : http;
  await new Promise((resolve) => {
    let settled = false;
    const done = (status, code, message) => {
      if (settled) return; settled = true;
      if (!res.headersSent) relayError(res, status, code, message);
      resolve();
    };
    const upstream = transport.request(target, { method: req.method, headers, agent: false, timeout: RELAY_TIMEOUT_MS }, (reply) => {
      const chunks = []; let size = 0;
      reply.on('data', (c) => { size += c.length; if (size > RELAY_REPLY_LIMIT) reply.destroy(new Error('reply too large')); else chunks.push(c); });
      reply.on('error', () => done(502, 'upstream_error', 'The relay could not be reached.'));
      reply.on('end', () => {
        if (settled) return; settled = true;
        const out = { 'content-type': 'application/json' };
        const retry = reply.headers['retry-after'];
        if (typeof retry === 'string' && /^\d{1,6}$/.test(retry)) out['retry-after'] = retry;
        res.writeHead(reply.statusCode || 502, out);
        res.end(reply.statusCode === 204 ? undefined : Buffer.concat(chunks));
        resolve();
      });
    });
    upstream.on('timeout', () => { upstream.destroy(); done(504, 'request_timeout', 'The relay took too long to answer.'); });
    upstream.on('error', () => done(502, 'upstream_error', 'The relay could not be reached.'));
    upstream.end(body ?? undefined);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
  let url;
  try { url = new URL(req.url, `http://${HOST}`); } catch { res.writeHead(400); return res.end(); }
  if (!trusted(req)) { res.writeHead(403, { 'content-type': 'text/plain' }); return res.end('forbidden origin'); }
  try {
    if (url.pathname === '/relay' || url.pathname.startsWith('/relay/')) return await relayProxy(req, res, url.pathname);
    if (req.method === 'POST' && url.pathname === '/hook') {
      // never fail a hook: Claude Code waits on this reply
      let body = ''; try { body = await readBody(req); } catch {}
      let reply = {};
      try { reply = handleHook(parseJson(body)); } catch (e) { console.error('hook error:', e); }
      return sendJson(res, 200, reply);
    }
    if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(res, 200, snapshot().state);
    if (req.method === 'POST' && url.pathname === '/api/whisper') {
      const { agentId, text } = parseJson(await readBody(req, 64_000)) || {};
      const a = typeof agentId === 'string' ? state.agents[agentId] : null;
      if (!a || typeof text !== 'string' || !text.trim()) return sendJson(res, 400, { error: 'unknown agent or empty text' });
      if (a.status === 'done') return sendJson(res, 409, { error: 'agent already finished' });
      if (a.whispers.filter((w) => !w.deliveredAt).length >= MAX_PENDING_WHISPERS) return sendJson(res, 429, { error: 'too many whispers waiting' });
      a.whispers.push({ text: trunc(text.trim(), 4000), at: now(), deliveredAt: null });
      if (a.whispers.length > 50) a.whispers.splice(0, a.whispers.length - 50);
      emitAgent(a);
      emitFx({ fx: 'whisper-queued', agentId });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/avatar') {
      const { agentId, avatar, applyToType } = parseJson(await readBody(req, 64_000)) || {};
      const a = typeof agentId === 'string' ? state.agents[agentId] : null;
      if (!a) return sendJson(res, 404, { error: 'unknown agent' });
      if (!HEROES.includes(avatar)) return sendJson(res, 400, { error: 'unknown hero' });
      a.avatar = avatar;
      if (applyToType) { prefs.typeAvatars[a.type] = a.avatar; savePrefs(); }
      emitAgent(a);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/clear') {
      for (const [id, a] of Object.entries(state.agents)) if (a.status === 'done') delete state.agents[id];
      broadcast(snapshot());
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'GET') {
      if (url.pathname === '/config.json') return sendJson(res, 200, CLIENT_CONFIG);
      if (url.pathname === '/api/health') return sendJson(res, 200, { app: 'swarm-village', version: VERSION, pid: process.pid, agents: Object.keys(state.agents).length });
      if (url.pathname === '/vendor/pixi.mjs') { if (!PIXI) { res.writeHead(500); return res.end('pixi.js not installed'); } return serveStatic(res, PIXI); }
      let rel; try { rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, ''); } catch { res.writeHead(400); return res.end(); }
      const file = path.resolve(PUBLIC, rel);
      if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
      return serveStatic(res, file);
    }
    res.writeHead(405); res.end();
  } catch (e) {
    if (e.status !== 413) console.error(e);
    if (!res.headersSent) sendJson(res, e.status || 500, { error: String(e.message || e) });
  }
});

// the page never sends us anything, so keep inbound frames tiny; reject cross-site handshakes
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096, verifyClient: ({ req }) => trusted(req) });
wss.on('connection', (ws) => {
  clients.add(ws);
  ws.on('error', () => clients.delete(ws)); // protocol errors must not crash the server
  ws.on('close', () => clients.delete(ws));
  ws.send(JSON.stringify(snapshot()));
});

server.requestTimeout = 30_000; // slow/stalled uploads
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use.` : e); process.exit(1); });
server.listen(PORT, HOST, () => console.log(`Swarm Village listening on http://${HOST}:${PORT}`));
