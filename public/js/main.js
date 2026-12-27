import { Application, Container, Assets, Rectangle } from '/vendor/pixi.mjs';
import { R, TW, TH, iso, CAT, HEROES, heroTitle, reducedMotion } from './config.js';
import { World } from './world.js';
import { Dolphins, Fountain } from './splashes.js';
import { SkyControls } from './weather.js';
import { Lighting, Rain } from './atmosphere.js';
import { Water } from './water.js';
import { Villager, Animal, FX, Sky, plate, bubble, easeOutBack } from './life.js';
import { AgentView } from './agents.js';
import { Islands } from './islands.js';
import { Harbor } from './harbor.js';
import { UI } from './ui.js';
import { loadRuntime } from './runtime.js';

const $ = (id) => document.getElementById(id);
const setLoad = (s) => { $('load-sub').textContent = s; };

// ------------------------------------------------------------------ boot
const runtime = await loadRuntime();
// The public site is only a harbor: agent HUD hidden, no local server to talk to.
document.body.classList.toggle('web', runtime.web);
await Promise.race([Promise.all(['700 14px Cinzel', '800 14px Cinzel', '700 12px "Nunito Sans"', '800 12px "Nunito Sans"'].map((f) => document.fonts.load(f))), new Promise((r) => setTimeout(r, 2500))]);
const app = new Application();
await app.init({ resizeTo: window, preference: 'webgl', backgroundAlpha: 0, antialias: true, resolution: Math.min(devicePixelRatio || 1, 2), autoDensity: true });
$('stage').appendChild(app.canvas);

setLoad('Gathering heroes and timber…');
const manifest = await (await fetch('/assets/manifest.json', { cache: 'no-cache' })).json();
const art = {};
await Promise.all(Object.entries(manifest).flatMap(([group, items]) => Object.entries(items).map(async ([name, info]) => {
  (art[group] ||= {})[name] = await Assets.load('/assets/' + info.src);
})));

// ------------------------------------------------------------------ layers
const camera = new Container();
app.stage.addChild(camera);
const L = {};
for (const k of ['sea', 'cliffs', 'terrain', 'groundTop', 'water', 'cloudShadows', 'ripples', 'overlay', 'world', 'haze', 'lights', 'sky', 'rain', 'fx', 'labels']) { L[k] = new Container(); camera.addChild(L[k]); }
L.groundGrid = L.terrain.addChild(new Container());
L.world.sortableChildren = true;
L.labels.sortableChildren = true;

setLoad('Raising the citadel…');
const world = new World(L, art);
world.buildGround();
world.buildEdges();
world.placeCity();
world.placeMountains();
world.placeNature();
world.placeLotMarkers();
// Bake the road masks and blurred shadows once, keeping moving water independent.
L.terrain.cacheAsTexture({ resolution: 1, antialias: false });
const controls = new SkyControls(reducedMotion);
const water = new Water(world);
const lighting = new Lighting(world);
const fountains = world.buildings.filter(b => b.name === 'fountain').map(b => new Fountain(world, b.sprite));
const dolphins = reducedMotion ? null : new Dolphins(world);
const rain = new Rain(L, camera);
const fx = new FX(L.fx);
const mapW = (2 * R + 1) * TW, mapH = (2 * R + 1) * TH;
const sky = new Sky(L.sky, L.cloudShadows, { w: mapW, h: mapH });

// ------------------------------------------------------------------ villagers + animals
setLoad('Waking the villagers…');
let seed = 77; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const heroKeys = Object.keys(art.heroes || {});
const villagers = [];
const roles = [...Array(15).fill('citizen'), 'farmer', 'farmer', 'farmer', 'guard', 'guard', 'miner', 'miner'];
roles.forEach((role, i) => villagers.push(new Villager(world, L.world, art.heroes[heroKeys[(i * 7) % heroKeys.length]], art.icons, role, rnd)));
const animals = [];
const herd = (name, n, zone, width, speed, opts = {}) => { if (!art.animals?.[name]) return; for (let i = 0; i < n; i++) animals.push(new Animal(L.world, art.animals[name], { width, zone, speed, rnd, ...opts })); };
const pasture = world.zones.pasture;
herd('cow', 3, pasture, 46, 10); herd('sheep', 4, pasture, 36, 12); herd('horse', 2, pasture, 50, 16); herd('pig', 2, pasture, 34, 12);
herd('chicken', 4, pasture, 19, 22, { hop: 3 }); herd('chicken', 3, [18.6, 6, 23.4, 7.4], 19, 22, { hop: 3 });
herd('deer', 3, world.zones.forest[0], 42, 18); herd('fox', 2, world.zones.forest[1], 32, 24); herd('deer', 1, world.zones.forest[1], 42, 18);
herd('dog', 1, [5.6, 5.6, 8.4, 8.4], 30, 30, { hop: 2.5 }); herd('cat', 1, [-8.4, 5.6, -5.6, 8.4], 22, 16); herd('cat', 1, [14.6, 11.6, 16, 15], 22, 16);

// ------------------------------------------------------------------ orchestrator (citadel)
const cit = world.citadel.sprite;
cit.eventMode = 'static'; cit.cursor = 'pointer';
const thPlate = plate('The Orchestrator');
const thBubble = bubble(art.icons);
L.labels.addChild(thPlate, thBubble); thPlate.zIndex = 9e5; thBubble.zIndex = 9e5;
const citTop = cit.y - cit.height;

// ------------------------------------------------------------------ camera
let zoom = 0.8, zoomTarget = 0.8, vel = { x: 0, y: 0 }, drag = null, dragMoved = false, camTween = null;
function lookAt(x, y, z = zoom, animate = true) {
  vel = { x: 0, y: 0 }; zoomAnchor = null; camTween = null;
  const left = rosterOpen() ? $('roster').offsetWidth + 24 : 0;
  const right = panelOpen() && innerWidth > 820 ? $('panel').offsetWidth + 24 : 0;
  const tx = (innerWidth + left - right) / 2 - x*z;
  const ty = innerHeight / 2 - y*z + (innerWidth <= 820 ? 48 : 14);
  if (!animate || reducedMotion) { zoom = zoomTarget = z; camera.scale.set(z); camera.position.set(tx, ty); return; }
  camTween = { x0: camera.x, y0: camera.y, z0: zoom, x1: tx, y1: ty, z1: z, t: 0 };
}
const panelOpen = () => !$('panel').classList.contains('hidden');
const rosterOpen = () => !runtime.web && !document.body.classList.contains('visiting') && innerWidth > 820 && !$('roster').classList.contains('collapsed');
function fitTown(animate) {
  const z = Math.max(.42, Math.min(1, innerWidth / 2100, innerHeight / 1600));
  lookAt(0, innerWidth <= 820 ? 65 : 142, z, animate);
}
function fitScale() {
  const left = rosterOpen() ? $('roster').offsetWidth + 24 : 0;
  const right = panelOpen() && innerWidth > 820 ? $('panel').offsetWidth + 24 : 0;
  return Math.min(Math.max(innerWidth*.5, innerWidth-left-right)/(mapW+220), Math.max(200,innerHeight-170)/(mapH+690));
}
function fitAll(animate) { lookAt(0, -146, fitScale(), animate); }

app.stage.eventMode = 'static';
app.stage.hitArea = new Rectangle(-1e5, -1e5, 2e5, 2e5);
app.stage.on('pointerdown', (e) => { drag = { x: e.global.x, y: e.global.y, cx: camera.x, cy: camera.y, t: performance.now() }; dragMoved = false; vel = { x: 0, y: 0 }; camTween = null; });
app.stage.on('globalpointermove', (e) => {
  if (!drag) return;
  const dx = e.global.x - drag.x, dy = e.global.y - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 6) dragMoved = true;
  const nx = drag.cx + dx, ny = drag.cy + dy;
  vel = { x: (nx - camera.x) * 0.6 + vel.x * 0.4, y: (ny - camera.y) * 0.6 + vel.y * 0.4 };
  camera.x = nx; camera.y = ny;
});
const endDrag = () => { drag = null; };
app.stage.on('pointerup', endDrag); app.stage.on('pointerupoutside', endDrag);
app.canvas.addEventListener('wheel', (e) => {
  e.preventDefault(); camTween = null;
  zoomTarget = Math.min(1.8, Math.max(Math.min(.3, fitScale()), zoomTarget * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
  zoomAnchor = { x: e.offsetX, y: e.offsetY };
}, { passive: false });
let zoomAnchor = null;
const zoomBy = (f) => { camTween = null; zoomTarget = Math.min(1.8, Math.max(Math.min(.3, fitScale()), zoomTarget * f)); zoomAnchor = { x: innerWidth / 2, y: innerHeight / 2 }; };
// The chat panel asks for this when it brings you home from somewhere else on the map.
window.addEventListener('swarm:center-town', () => fitTown(true));
$('z-in').onclick = () => zoomBy(1.25); $('z-out').onclick = () => zoomBy(1 / 1.25); $('z-fit').onclick = () => fitAll(true);
window.addEventListener('keydown', (e) => { if (e.target.closest('textarea,input,select')) return; if (e.key === '+' || e.key === '=') zoomBy(1.2); if (e.key === '-') zoomBy(1 / 1.2); if (e.key === 'f') fitTown(true); });

// ------------------------------------------------------------------ app state + shared context
const views = new Map();
const retired = new Set();
// ids come from hook payloads: keep "__proto__"/"toString"-style keys off Object.prototype
const dict = (o) => Object.assign(Object.create(null), o);
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ctx = {
  web: runtime.web, world, layers: L, art, fx, views, agents: dict(), sessions: dict(), currentSession: null, selectedId: null, hoverId: null,
  dragged: () => dragMoved,
  hover(id, on, fromRoster) {
    ctx.hoverId = on ? id : null;
    const v = views.get(id); if (v) v.hovered = on;
    if (!fromRoster) ui.tip(on ? id : null);
    ui.renderRoster();
  },
  select(id) {
    ctx.selectedId = id;
    if (id) { harbor.close(); ui.open(id); } else ui.close();
  },
  focusAgent(id) { const v = views.get(id); if (v) lookAt(v.center.x, v.center.y - 40, Math.max(zoom, 0.95)); },
  whisperFx(id) { const v = views.get(id); if (v) { fx.emit(iso(0, 0).x, citTop + 40, { n: 12, kind: 'glow', color: 0x9fd8ff, speed: 120, up: 80, size: 8, life: 1 }); fx.ring(v.hero.c.x, v.hero.c.y, 0x8fd3ff, 60); } },
};
const ui = new UI(ctx);
const islands = new Islands({
  ctx, app, camera, lookAt, thPlate, thBubble,
  onHarbor: () => harbor.open(),
  onMove: (x, y) => harbor.client?.move(x, y),
  onProject: () => harbor.open('chat'),
});
const harbor = new Harbor(ctx, islands, () => ui.tip(null), runtime);
window.__village = ctx; window.__app = app;
cit.on('pointerover', () => { if (!harbor.away && !runtime.web) ui.tip('orchestrator'); });
cit.on('pointerout', () => ui.tip(null));
cit.on('pointertap', () => { if (!dragMoved) { if (harbor.away) harbor.open('chat'); else if (runtime.web) harbor.open(); else ctx.select('orchestrator'); } });
$('session-select').addEventListener('change', (e) => { ctx.currentSession = e.target.value; syncViews(); });
// many hook events per frame during a big swarm: rebuild views/roster at most once per frame
let syncQueued = false;
function scheduleSync() {
  if (syncQueued) return; syncQueued = true;
  const run = () => { if (!syncQueued) return; syncQueued = false; syncViews(); };
  requestAnimationFrame(run); setTimeout(run, 250); // rAF is paused in hidden tabs
}

function visibleAgents() { return Object.values(ctx.agents).filter((a) => !ctx.currentSession || a.sessionId === ctx.currentSession); }
function pickSession() {
  const list = Object.values(ctx.sessions).sort((p, q) => q.lastSeen - p.lastSeen);
  if (!ctx.currentSession || !ctx.sessions[ctx.currentSession]) ctx.currentSession = list[0]?.id || null;
}
function syncViews() {
  syncQueued = false;
  // Give working agents priority when there are more agents than available plots.
  const vis = visibleAgents().sort((p, q) => (p.status === 'done') - (q.status === 'done') || p.startedAt - q.startedAt);
  const want = new Set(vis.map((a) => a.id));
  for (const [id, v] of views) if (!want.has(id)) { v.destroy(); views.delete(id); }
  for (const a of vis) {
    if (views.has(a.id)) { views.get(a.id).update(a); continue; }
    if (retired.has(a.id)) { if (a.status !== 'done') retired.delete(a.id); else continue; } // resumed agents come back
    if (!world.hasRoom()) {
      // a finished agent that never had a plot only gets a free one; recycling another
      // finished agent's plot for it would just churn the village forever
      if (a.status === 'done') continue;
      // recycle the plot of the longest-finished agent (it stays in the roster)
      const old = [...views.values()].filter((v) => v.agent.status === 'done' && v.reported).sort((p, q) => p.doneAt - q.doneAt)[0];
      if (!old) continue;
      old.destroy(); views.delete(old.id); retired.add(old.id);
    }
    try { views.set(a.id, new AgentView(ctx, a)); } catch (e) { console.warn('could not place agent', a.id, e); }
  }
  ui.renderSession(); ui.renderStats(); ui.renderRoster();
  const s = ctx.sessions[ctx.currentSession];
  thPlate.set('The Orchestrator', '', 0xe9c46a);
  if (s?.currentTool) { const c = CAT[s.currentTool.cat] || CAT.tinker; thBubble.set(c.icon, s.currentTool.summary || s.currentTool.tool); } else thBubble.visible = false;
}

const toolTimes = [];
setInterval(() => { const cut = Date.now() - 60000; while (toolTimes.length && toolTimes[0] < cut) toolTimes.shift(); ui.renderStats(toolTimes.length); }, 1000);

setInterval(() => ui.renderSession(), 60000); // quiet sessions leave the menu without an event

let booted = false;
function connect() {
  if (runtime.web) { $('conn').className = 'conn visitor'; $('conn-text').textContent = 'Visitor'; $('session-name').textContent = 'Public harbor'; return; }
  const ws = new WebSocket(`ws://${location.host}/ws`);
  const conn = $('conn'), ct = $('conn-text');
  ws.onopen = () => { conn.className = 'conn live'; ct.textContent = 'Online'; };
  ws.onclose = () => { conn.className = 'conn down'; ct.textContent = 'Reconnecting'; setTimeout(connect, 1500); };
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.type === 'snapshot') {
      ctx.agents = dict(msg.state.agents); ctx.sessions = dict(msg.state.sessions); pickSession(); syncViews(); booted = true;
      for (const id of retired) if (!ctx.agents[id]) retired.delete(id);
    } else if (msg.type === 'agent') {
      const a = msg.agent, prev = ctx.agents[a.id];
      ctx.agents[a.id] = a;
      if (!ctx.sessions[a.sessionId]) ctx.sessions[a.sessionId] = { id: a.sessionId, lastSeen: Date.now() };
      pickSession();
      if (a.sessionId === ctx.currentSession) {
        scheduleSync();
        if (!prev && booted) ui.toast('arrive', a);
        if (prev && prev.status !== 'done' && a.status === 'done') { ui.toast('done', a); ui.chronicle('trophy', `<b>${escHtml(heroTitle(a))}</b> completed “${escHtml(a.description || 'the quest')}”`); }
        if (prev && prev.avatar !== a.avatar) ui.renderRoster();
      }
      if (ctx.selectedId === a.id) ui.renderPanel();
    } else if (msg.type === 'remove') { // server pruned old finished agents, or a session closed
      for (const id of msg.ids || []) { delete ctx.agents[id]; retired.delete(id); }
      for (const id of msg.sessions || []) delete ctx.sessions[id];
      if (msg.sessions && ctx.selectedId && (!ctx.sessions[ctx.currentSession] || msg.ids?.includes(ctx.selectedId))) ctx.select(null);
      pickSession();
      scheduleSync();
    } else if (msg.type === 'session') {
      ctx.sessions[msg.session.id] = msg.session; pickSession(); scheduleSync();
    } else if (msg.type === 'fx') {
      if (msg.fx === 'tool') toolTimes.push(Date.now());
      if (msg.agentId) {
        const v = views.get(msg.agentId); if (!v) return;
        const a = ctx.agents[msg.agentId];
        if (msg.fx === 'tool') {
          v.fx('tool', msg.cat);
          const c = CAT[msg.cat] || CAT.tinker;
          if (a?.currentTool) ui.chronicle(c.icon, `<b>${escHtml(a.name)}</b> ${c.verb} ${escHtml(a.currentTool.summary || a.currentTool.tool)}`);
        } else if (msg.fx === 'error') {
          v.fx('error');
          if (harbor.away) harbor.notice('An agent at home encountered an error.');
        }
        else if (msg.fx === 'whisper-delivered') { v.fx('whisper'); ui.chronicle('messenger', `<b>${escHtml(a?.name)}</b> received your whisper`); }
      } else if (msg.fx === 'tool' && msg.sessionId === ctx.currentSession && msg.cat === 'summon') {
        const g = iso(world.gate[0], world.gate[1]);
        fx.ring(0, 40, 0xffd34d, 260); fx.emit(0, citTop + 30, { n: 18, kind: 'star', color: 0xffe066, speed: 170, up: 140, size: 6, life: 1.1 });
        fx.emit(g.x, g.y - 10, { n: 10, kind: 'glow', color: 0xffe08a, speed: 80, up: 40, size: 10, life: 0.8 });
      }
    }
  };
}

// ------------------------------------------------------------------ main loop
fitTown(false);
connect();
if (runtime.web) harbor.open();
setTimeout(() => $('loading').classList.add('out'), 250);
setTimeout(() => $('loading').remove(), 1100);

let t = 0, ambientTime = 0, coastStart = 0;
app.ticker.add((tk) => {
  const dt = Math.min(0.25, tk.deltaMS / 1000); t += dt;
  const elapsed = Math.min(.5, tk.elapsedMS / 1000);
  // camera
  if (camTween) {
    camTween.t = Math.min(1, camTween.t + elapsed * 1.6);
    const k = 1 - Math.pow(1 - camTween.t, 3);
    zoom = zoomTarget = camTween.z0 + (camTween.z1 - camTween.z0) * k;
    camera.scale.set(zoom);
    camera.x = camTween.x0 + (camTween.x1 - camTween.x0) * k; camera.y = camTween.y0 + (camTween.y1 - camTween.y0) * k;
    if (camTween.t >= 1) camTween = null;
  } else {
    if (Math.abs(zoomTarget - zoom) > 0.0005 && zoomAnchor) {
      const before = camera.toLocal(zoomAnchor);
      zoom += (zoomTarget - zoom) * Math.min(1, dt * 14);
      camera.scale.set(zoom);
      const after = camera.toGlobal(before);
      camera.x += zoomAnchor.x - after.x; camera.y += zoomAnchor.y - after.y;
    }
    if (!drag && (Math.abs(vel.x) > 0.1 || Math.abs(vel.y) > 0.1)) { camera.x += vel.x; camera.y += vel.y; vel.x *= 0.9; vel.y *= 0.9; }
  }
  // world
  controls.update(elapsed);
  if (!reducedMotion) ambientTime += elapsed;
  const { night, rain: amount } = controls;
  water.update(ambientTime, night, amount);
  dolphins?.update(ambientTime - coastStart);
  for (const fountain of fountains) fountain.update(ambientTime);
  lighting.update(ambientTime, night, amount);
  rain.update(ambientTime, amount, reducedMotion);
  sky.update(dt, t);
  for (const v of villagers) v.update(dt, t, L.fx);
  for (const a of animals) a.update(dt, t);
  for (const v of views.values()) v.tick(dt, t, zoom);
  for (const d of world.decorAt.values()) if (d.isTree) d.skew.x = Math.sin(t * 1.1 + d.sway) * 0.018;
  // orchestrator labels
  const sc = Math.min(1.5, Math.max(0.75, 1 / zoom));
  thPlate.position.set(0, citTop - 18); thPlate.scale.set(sc);
  thBubble.position.set(120, citTop + 40 + Math.sin(t * 3) * 3);
  if (thBubble.pop < 1) thBubble.pop = Math.min(1, thBubble.pop + dt * 5);
  thBubble.scale.set(easeOutBack(thBubble.pop) * sc);
  fx.update(dt);
  islands.tick(dt, t, zoom, night);
});
// Keep whatever is at the centre of the screen centred when the window changes size.
let lastSize = { w: innerWidth, h: innerHeight };
window.addEventListener('resize', () => {
  camera.x += (innerWidth - lastSize.w) / 2; camera.y += (innerHeight - lastSize.h) / 2;
  if (camTween) { camTween.x1 += (innerWidth - lastSize.w) / 2; camTween.y1 += (innerHeight - lastSize.h) / 2; }
  lastSize = { w: innerWidth, h: innerHeight };
});
