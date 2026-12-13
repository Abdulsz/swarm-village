// Characters, villagers, animals, birds, clouds, particles.
import { Container, Graphics, Sprite, Text } from '/vendor/pixi.mjs';
import { iso, reducedMotion } from './config.js';
import { cloudTexture, glowTexture } from './textures.js';

const OUT = 0x1d1408;
const lerp = (a, b, t) => a + (b - a) * t;
export const easeOutBack = (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };

// ------------------------------------------------------------------ Actor (anything that walks)
export class Actor {
  constructor(layer, tex, { height, width, speed = 48, ring = null, hop = 3 } = {}) {
    this.layer = layer;
    this.c = new Container();
    this.shadow = new Graphics();
    this.body = new Sprite(tex);
    this.body.anchor.set(0.5, 0.97);
    const s = width ? width / tex.width : height / tex.height;
    this.baseScale = s;
    this.body.scale.set(s);
    this.w = tex.width * s;
    this.shadow.ellipse(0, 0, this.w * 0.36, this.w * 0.14).fill({ color: 0x000000, alpha: 0.28 });
    if (ring) { this.ring = new Graphics(); this.c.addChild(this.ring); this.ringColor = ring; }
    this.c.addChild(this.shadow, this.body);
    layer.addChild(this.c);
    this.speed = speed; this.hop = hop;
    this.path = []; this.facing = 1; this.walkT = Math.random() * 10; this.phase = Math.random() * 10;
    this.onArrive = null;
  }
  setTexture(tex, height) { this.body.texture = tex; const s = height / tex.height; this.baseScale = s; this.body.scale.set(s * this.facing, s); }
  at(x, y) { this.c.position.set(x, y); this.c.zIndex = y; return this; }
  walkTo(points, onArrive) { this.path = points.slice(); this.onArrive = onArrive || null; }
  get moving() { return this.path.length > 0; }
  update(dt, t) {
    const p = this.c.position;
    if (this.path.length) {
      const target = this.path[0];
      const dx = target.x - p.x, dy = target.y - p.y, d = Math.hypot(dx, dy);
      const step = this.speed * dt;
      if (d <= step) { p.set(target.x, target.y); this.path.shift(); if (!this.path.length && this.onArrive) { const f = this.onArrive; this.onArrive = null; f(); } }
      else { p.x += (dx / d) * step; p.y += (dy / d) * step; if (Math.abs(dx) > 0.5) this.facing = dx > 0 ? -1 : 1; }
      this.walkT += dt * this.speed / 9;
      const b = Math.abs(Math.sin(this.walkT));
      this.body.y = -b * this.hop;
      this.body.rotation = Math.sin(this.walkT) * 0.06;
      this.body.scale.set(this.baseScale * this.facing * (1 + b * 0.02), this.baseScale * (1 - b * 0.025 + 0.02));
    } else {
      // idle breathing
      const br = Math.sin(t * 2.2 + this.phase);
      this.body.y = 0; this.body.rotation = lerp(this.body.rotation, this.idleLean || 0, 0.1);
      this.body.scale.set(this.baseScale * this.facing, this.baseScale * (1 + br * 0.012));
    }
    this.c.zIndex = p.y;
    if (this.ring) {
      const r = this.ring; r.clear();
      const pulse = 0.5 + Math.sin(t * 3 + this.phase) * 0.25;
      r.ellipse(0, 0, this.w * 0.62, this.w * 0.25).fill({ color: this.ringColor, alpha: 0.18 * pulse + 0.08 });
      r.ellipse(0, 0, this.w * 0.62, this.w * 0.25).stroke({ width: 2, color: this.ringColor, alpha: 0.55 + pulse * 0.3 });
    }
  }
  destroy() { this.c.destroy({ children: true }); }
}

export const cellPts = (cells) => cells.map(([x, y]) => { const p = iso(x + (Math.random() - 0.5) * 0.5, y + (Math.random() - 0.5) * 0.5); return p; });

// ------------------------------------------------------------------ Emote bubble (small icon over villagers)
export function makeEmote(iconTex) {
  const c = new Container();
  const bg = new Graphics();
  bg.roundRect(-14, -14, 28, 28, 14).fill({ color: 0xfff8ea, alpha: 0.95 }).stroke({ width: 1.5, color: 0x6b4a1f, alpha: 0.7 });
  bg.poly([-4, 13, 4, 13, 0, 20]).fill({ color: 0xfff8ea, alpha: 0.95 });
  const ic = new Sprite(iconTex); ic.anchor.set(0.5); ic.scale.set(20 / Math.max(iconTex.width, iconTex.height));
  c.addChild(bg, ic); c.alpha = 0;
  return c;
}

// ------------------------------------------------------------------ Villagers
export class Villager {
  constructor(world, layer, tex, icons, role, rnd) {
    this.world = world; this.icons = icons; this.role = role; this.rnd = rnd;
    this.a = new Actor(layer, tex, { height: 40 + rnd() * 4, speed: 34 + rnd() * 18 });
    this.emote = null; this.wait = rnd() * 4; this.state = 'idle';
    const start = role === 'farmer' ? this.fieldCell() : world.randomRoadCell(rnd);
    const p = iso(start[0], start[1]); this.a.at(p.x, p.y);
    this.cell = start;
    this.labelLayer = null;
  }
  fieldCell() { const f = this.world.fields[Math.floor(this.rnd() * this.world.fields.length)]; return [Math.round(lerp(f[0], f[2], this.rnd())), Math.round(lerp(f[1], f[3], this.rnd()))]; }
  pickGoal() {
    const W = this.world, r = this.rnd();
    if (this.role === 'farmer') return { cell: this.fieldCell(), poi: { icon: 'tinker', what: 'tends the crops' }, near: true };
    if (this.role === 'guard') { const ring = [[10, 10], [10, -10], [-10, -10], [-10, 10]]; this.gi = ((this.gi ?? Math.floor(r * 4)) + 1) % 4; return { cell: ring[this.gi] }; }
    if (this.role === 'miner') { this.mi = !this.mi; return this.mi ? { cell: W.caveMouth, poi: { icon: 'forge', what: 'is mining crystals' } } : { cell: [5, -3], poi: { icon: 'trade', what: 'sells crystals' } }; }
    if (r < 0.7 && W.pois.length) { const p = W.pois[Math.floor(this.rnd() * W.pois.length)]; return { cell: [p.x, p.y], poi: p }; }
    return { cell: W.randomRoadCell(this.rnd) };
  }
  update(dt, t, fxLayer) {
    this.a.update(dt, t);
    if (this.emote) {
      this.emote.position.set(this.a.c.x, this.a.c.y - 58 + Math.sin(t * 3) * 2);
      this.emote.alpha = lerp(this.emote.alpha, this.state === 'busy' ? 1 : 0, 0.15);
      if (this.state !== 'busy' && this.emote.alpha < 0.02) { this.emote.destroy({ children: true }); this.emote = null; }
    }
    if (this.a.moving) return;
    this.wait -= dt;
    if (this.state === 'busy') {
      this.a.idleLean = Math.sin(t * 4 + this.a.phase) * 0.06;
      if (this.wait <= 0) { this.state = 'idle'; this.a.idleLean = 0; this.wait = 0.5 + this.rnd() * 2; }
      return;
    }
    if (this.wait > 0) return;
    const goal = this.pickGoal();
    const path = this.world.findPath(this.cell, goal.cell);
    if (!path || path.length < 2) { this.wait = 1 + this.rnd() * 2; return; }
    this.state = 'walking';
    this.a.walkTo(cellPts(path), () => {
      this.cell = goal.cell;
      if (goal.poi?.icon && this.icons[goal.poi.icon]) {
        this.state = 'busy'; this.wait = 3 + this.rnd() * 6;
        if (!this.emote) { this.emote = makeEmote(this.icons[goal.poi.icon]); fxLayer.addChild(this.emote); }
        this.doing = goal.poi.what;
      } else { this.state = 'idle'; this.wait = 0.5 + this.rnd() * 3; }
    });
  }
}

// ------------------------------------------------------------------ Animals (wander inside a zone)
export class Animal {
  constructor(layer, tex, { width, zone, speed = 18, hop = 1.5, rnd, grazes = true }) {
    this.a = new Actor(layer, tex, { width, speed, hop });
    this.zone = zone; this.rnd = rnd; this.grazes = grazes;
    const [gx, gy] = this.randomIn(); const p = iso(gx, gy); this.a.at(p.x, p.y);
    this.wait = rnd() * 5;
  }
  randomIn() { const z = this.zone; return [lerp(z[0], z[2], this.rnd()), lerp(z[1], z[3], this.rnd())]; }
  update(dt, t) {
    this.a.update(dt, t);
    if (this.a.moving) return;
    if (this.grazes) this.a.idleLean = Math.sin(t * 1.3 + this.a.phase) > 0.6 ? 0.08 : 0;
    this.wait -= dt;
    if (this.wait > 0) return;
    const [gx, gy] = this.randomIn();
    const p = iso(gx, gy);
    this.a.walkTo([p]);
    this.wait = 2 + this.rnd() * 7;
  }
}

// ------------------------------------------------------------------ Particles
export class FX {
  static MAX = 1500;
  constructor(layer) { this.layer = layer; this.list = []; this.glow = glowTexture(); }
  emit(x, y, { n = 8, color = 0xffffff, speed = 120, up = 140, life = 0.9, size = 4, gravity = 260, kind = 'dot', spread = Math.PI } = {}) {
    if (reducedMotion) n = Math.ceil(n / 3);
    // hook events keep arriving while the tab is hidden (ticker paused) or during a huge swarm:
    // never let particles pile up without bound
    n = Math.min(n, FX.MAX - this.list.length);
    for (let i = 0; i < n; i++) {
      let g;
      if (kind === 'glow' || kind === 'smoke') { g = new Sprite(this.glow); g.anchor.set(0.5); g.tint = color; g.scale.set(size / 32); g.alpha = kind === 'smoke' ? 0.55 : 0.9; if (kind === 'glow') g.blendMode = 'add'; }
      else {
        g = new Graphics();
        if (kind === 'coin') g.circle(0, 0, size).fill(0xffd34d).stroke({ width: 1.5, color: 0x9c6100 });
        else if (kind === 'star') g.star(0, 0, 5, size, size / 2.2).fill(color);
        else if (kind === 'leaf') g.ellipse(0, 0, size, size / 2).fill(color);
        else g.circle(0, 0, size).fill(color);
      }
      g.position.set(x, y);
      const a = -Math.PI / 2 + (Math.random() - 0.5) * spread, v = speed * (0.5 + Math.random() * 0.7);
      this.list.push({ g, vx: Math.cos(a) * v, vy: Math.sin(a) * v - up * Math.random(), life, max: life, gravity, kind, spin: (Math.random() - 0.5) * 8, s0: g.scale.x });
      this.layer.addChild(g);
    }
  }
  ring(x, y, color = 0xffd34d, max = 120, life = 0.9) {
    if (this.list.length >= FX.MAX) return;
    const g = new Graphics(); g.position.set(x, y); this.layer.addChild(g);
    this.list.push({ g, ring: true, life, max: life, color, rmax: max });
  }
  update(dt) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i]; p.life -= dt;
      if (p.life <= 0) { p.g.destroy(); this.list.splice(i, 1); continue; }
      const t = 1 - p.life / p.max;
      if (p.ring) { p.g.clear(); const r = p.rmax * easeOutBack(Math.min(1, t * 1.15)); p.g.ellipse(0, 0, r, r / 2).stroke({ width: 4 * (1 - t) + 1, color: p.color, alpha: 1 - t }); continue; }
      p.vy += p.gravity * dt; p.g.x += p.vx * dt; p.g.y += p.vy * dt;
      if (p.kind === 'smoke') { p.g.scale.set(p.s0 * (1 + t * 2.4)); p.g.alpha = 0.5 * (1 - t); }
      else if (p.kind === 'glow') { p.g.alpha = 0.9 * (1 - t); }
      else { p.g.rotation += p.spin * dt; p.g.alpha = Math.min(1, (p.life / p.max) * 2); }
    }
  }
}

// ------------------------------------------------------------------ Sky: clouds + birds
export class Sky {
  constructor(skyLayer, shadowLayer, bounds) {
    this.clouds = []; this.birds = []; this.bounds = bounds;
    for (let i = 0; i < 5; i++) {
      const tex = cloudTexture(i + 3);
      const s = new Sprite(tex); s.anchor.set(0.5); const sc = 1.3 + Math.random() * 0.9; s.scale.set(sc * 1.5, sc * 0.75); s.alpha = 0.2;
      const sh = new Sprite(tex); sh.anchor.set(0.5); sh.scale.set(sc * 1.7, sc * 0.8); sh.tint = 0x0a2a10; sh.alpha = 0.13;
      const c = { s, sh, x: (Math.random() - 0.5) * bounds.w, y: (Math.random() - 0.5) * bounds.h - 200, v: 8 + Math.random() * 10 };
      skyLayer.addChild(s); shadowLayer.addChild(sh); this.clouds.push(c);
    }
    this.skyLayer = skyLayer;
    this.nextFlock = 3;
  }
  update(dt, t) {
    for (const c of this.clouds) {
      c.x += c.v * dt; c.y += c.v * 0.25 * dt;
      if (c.x > this.bounds.w / 2 + 600) { c.x = -this.bounds.w / 2 - 600; c.y = (Math.random() - 0.5) * this.bounds.h - 200; }
      c.s.position.set(c.x, c.y - 260); c.sh.position.set(c.x + 90, c.y + 120);
    }
    this.nextFlock -= dt;
    if (this.nextFlock <= 0) { this.spawnFlock(); this.nextFlock = 9 + Math.random() * 14; }
    for (let i = this.birds.length - 1; i >= 0; i--) {
      const b = this.birds[i]; b.x += b.vx * dt; b.y += b.vy * dt;
      const flap = Math.sin(t * 12 + b.ph) * 4;
      b.g.clear(); b.g.moveTo(-7, flap).quadraticCurveTo(-3, -2, 0, 1).quadraticCurveTo(3, -2, 7, flap).stroke({ width: 2, color: 0x2a2a35, alpha: 0.85 });
      b.g.position.set(b.x, b.y);
      if (Math.abs(b.x) > this.bounds.w) { b.g.destroy(); this.birds.splice(i, 1); }
    }
  }
  spawnFlock() {
    const dir = Math.random() < 0.5 ? 1 : -1, n = 3 + Math.floor(Math.random() * 4);
    const y0 = (Math.random() - 0.5) * this.bounds.h * 0.8 - 200, x0 = -dir * this.bounds.w * 0.7;
    for (let i = 0; i < n; i++) {
      const g = new Graphics(); this.skyLayer.addChild(g);
      this.birds.push({ g, x: x0 - dir * i * 26, y: y0 + (i % 2 ? 1 : -1) * i * 12, vx: dir * 95, vy: -6, ph: Math.random() * 6 });
    }
  }
}

// ------------------------------------------------------------------ Labels (crisp, counter-scaled)
export function plate(text, gold = 0xe9c46a) {
  const c = new Container();
  const bg = new Graphics(), dot = new Graphics();
  const t = new Text({ text, style: { fontFamily: 'Cinzel, Georgia, serif', fontWeight: '700', fontSize: 14, fill: 0xfff3d8, letterSpacing: 0.55 } });
  const sub = new Text({ text: '', style: { fontFamily: 'Nunito Sans, Segoe UI, sans-serif', fontWeight: '600', fontSize: 10.5, fill: 0xd8c9ac, letterSpacing: 0.25 } });
  t.anchor.set(0.5, 0.5); sub.anchor.set(0.5, 0.5);
  c.addChild(bg, dot, t, sub);
  c.set = (title, subtitle, status = gold) => {
    t.text = title; sub.text = subtitle || '';
    const w = Math.max(t.width, sub.width) + 36, h = subtitle ? 38 : 27;
    bg.clear();
    bg.roundRect(-w / 2, -h / 2 + 3, w, h, 7).fill({ color: 0x050509, alpha: 0.34 });
    bg.roundRect(-w / 2, -h / 2, w, h, 7).fill({ color: 0x211a1d, alpha: 0.96 }).stroke({ width: 1.4, color: gold, alpha: 0.82 });
    bg.roundRect(-w / 2 + 2, 0, w - 4, h / 2 - 2, 5).fill({ color: 0x100e15, alpha: 0.32 });
    bg.rect(-w / 2 + 8, -h / 2 + 2, w - 16, 1).fill({ color: 0xffe6aa, alpha: 0.26 });
    bg.roundRect(-w / 2 + 3, -h / 2 + 3, w - 6, h - 6, 5).stroke({ width: 0.7, color: 0xf5d18a, alpha: 0.18 });
    bg.poly([-5, h / 2 - 1, 5, h / 2 - 1, 0, h / 2 + 6]).fill({ color: 0x211a1d, alpha: 0.96 }).stroke({ width: 1, color: gold, alpha: 0.55 });
    dot.clear(); dot.circle(-w / 2 + 12, subtitle ? -7 : 0, 4.3).fill({ color: 0x08080b, alpha: 0.9 });
    dot.circle(-w / 2 + 12, subtitle ? -7 : 0, 3.2).fill(status);
    dot.circle(-w / 2 + 11, subtitle ? -8 : -1, 1).fill({ color: 0xffffff, alpha: 0.7 });
    t.position.set(6, subtitle ? -7 : 0); sub.position.set(6, 9);
  };
  c.set(text);
  return c;
}

export function bubble(icons) {
  const c = new Container();
  const bg = new Graphics();
  const ic = new Sprite(); ic.anchor.set(0.5);
  const tx = new Text({ text: '', style: { fontFamily: 'Nunito Sans, Segoe UI, sans-serif', fontWeight: '700', fontSize: 11.5, fill: 0x342719 } });
  tx.anchor.set(0, 0.5);
  c.addChild(bg, ic, tx); c.visible = false; c.pop = 1;
  c.set = (icon, text) => {
    const tex = icons[icon]; if (tex) { ic.texture = tex; ic.scale.set(24 / Math.max(tex.width, tex.height)); }
    tx.text = text ? (text.length > 30 ? text.slice(0, 29) + '…' : text) : '';
    const w = 40 + (text ? tx.width + 12 : 0), h = 36;
    bg.clear();
    bg.roundRect(-20, -h / 2 + 3, w, h, 14).fill({ color: 0x20150e, alpha: 0.19 });
    bg.roundRect(-20, -h / 2, w, h, 14).fill(0xfff5df).stroke({ width: 1.4, color: 0xb68f58 });
    bg.roundRect(-17, -h / 2 + 3, w - 6, h - 6, 11).stroke({ width: 0.7, color: 0xffffff, alpha: 0.7 });
    bg.poly([-7, h / 2 - 1, 4, h / 2 - 1, -8, h / 2 + 8]).fill(0xfff5df).stroke({ width: 1, color: 0xb68f58 });
    ic.position.set(0, 0); tx.position.set(20, 0);
    if (!c.visible || c.lastIcon !== icon) c.pop = 0;
    c.lastIcon = icon; c.visible = true;
  };
  return c;
}
