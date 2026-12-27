// An agent = a guild building on a lot + its hero + a nameplate + an activity bubble.
import { Graphics, Sprite, Rectangle } from '/vendor/pixi.mjs';
import { iso, unIso, HEROES, CAT, niceType } from './config.js';
import { Actor, cellPts, plate, bubble, easeOutBack } from './life.js';
import { SIZE } from './world.js';

const STATUS_COLOR = { spawning: 0x7cc4ff, working: 0xffc94d, done: 0x7ee06a };

export class AgentView {
  constructor(ctx, agent) {
    this.ctx = ctx; this.id = agent.id; this.agent = agent;
    const { world, layers } = ctx;
    this.lot = world.claimLot(agent.id);
    if (!this.lot) throw new Error('no free plot');
    const l = this.lot;
    this.front = iso(l.cx + 1.5, l.cy + 1.5);
    this.center = iso(l.cx, l.cy);

    // building
    this.building = new Sprite();
    this.building.anchor.set(0.5, 1);
    this.building.position.set(this.front.x, this.front.y + 6);
    this.building.zIndex = this.front.y;
    layers.world.addChild(this.building);
    this.setBuilding();
    this.building.scale.set(0.001);
    this.buildT = -0.9; // starts rising when the hero arrives (or after a moment)

    // banner flag shown when done
    this.flag = new Graphics(); this.flag.visible = false; layers.world.addChild(this.flag);

    // hero
    const heroTex = ctx.art.heroes[agent.avatar] || Object.values(ctx.art.heroes)[0];
    this.hero = new Actor(layers.world, heroTex, { height: 52, speed: 120, ring: 0xffd36a, hop: 4 });
    const g = iso(world.gate[0], world.gate[1]);
    this.hero.at(g.x, g.y);
    this.hero.c.alpha = 0;
    const path = world.findPath(world.gate, l.stand);
    this.hero.walkTo(path ? cellPts(path) : [iso(l.stand[0], l.stand[1])], () => { this.arrived = true; if (this.buildT < 0) this.buildT = 0; this.hero.facing = 1; });
    this.standPt = iso(l.stand[0], l.stand[1]);

    // labels
    this.plate = plate('');
    this.bubble = bubble(ctx.art.icons);
    layers.labels.addChild(this.plate, this.bubble);

    // interaction
    for (const t of [this.building, this.hero.c]) {
      t.eventMode = 'static'; t.cursor = 'pointer';
      t.on('pointerover', () => ctx.hover(this.id, true));
      t.on('pointerout', () => ctx.hover(this.id, false));
      t.on('pointertap', (e) => { if (!ctx.dragged()) ctx.select(this.id); });
    }
    this.hero.c.hitArea = new Rectangle(-20, -56, 40, 60);

    this.puffT = 0; this.jump = 0;
    this.update(agent, true);
    ctx.fx.ring(g.x, g.y, 0xffd36a, 120);
    ctx.fx.emit(g.x, g.y - 20, { n: 14, kind: 'glow', color: 0xffe08a, speed: 90, up: 60, size: 10, gravity: 40, life: 0.9 });
  }

  setBuilding() {
    const guild = HEROES[this.agent.avatar]?.guild || 'workshop';
    const tex = this.ctx.art.guilds[guild] || this.ctx.art.buildings[guild];
    if (!tex) return;
    this.building.texture = tex;
    this.bScale = (SIZE[guild]?.w || 200) / tex.width;
    this.guild = guild;
    this.roofY = -tex.height * this.bScale;
  }

  update(agent, first = false) {
    const prev = this.agent; this.agent = agent;
    if (!first && prev.avatar !== agent.avatar) {
      this.setBuilding();
      const tex = this.ctx.art.heroes[agent.avatar]; if (tex) this.hero.setTexture(tex, 52);
      this.ctx.fx.emit(this.front.x, this.front.y - 60, { n: 16, kind: 'glow', color: 0xffe08a, speed: 120, up: 80, size: 9, life: 0.8 });
    }
    const st = agent.status;
    if (st !== 'done' && this.doneAt) this.resume();
    this.plateKey = null; this.refreshPlate();
    if (st === 'done') {
      this.bubble.set('trophy', 'Quest complete');
      if (!this.doneAt) { this.doneAt = performance.now(); this.leave(); }
    } else if (agent.currentTool) {
      const c = CAT[agent.currentTool.cat] || CAT.tinker;
      this.bubble.set(c.icon, agent.currentTool.summary || agent.currentTool.tool);
    } else if (agent.whispers?.some((w) => !w.deliveredAt)) {
      this.bubble.set('messenger', 'whisper waiting…');
    } else if (st === 'spawning') {
      this.bubble.set('scroll', agent.description || 'arriving');
    } else this.bubble.visible = false;
    this.hero.ringColor = STATUS_COLOR[st] || 0xffd36a;
  }

  refreshPlate() {
    const a = this.agent, rich = this.hovered || this.ctx.selectedId === this.id;
    const key = `${a.name}|${a.avatar}|${a.type}|${a.status}|${a.branch}|${rich}`;
    if (key === this.plateKey) return; this.plateKey = key;
    const branch = a.branch && `on ${a.branch.length > 24 ? a.branch.slice(0, 23) + '…' : a.branch}`;
    this.plate.set(a.name || niceType(a.type), branch ? branch : rich ? `${HEROES[a.avatar]?.name || ''} · ${niceType(a.type)}` : '', STATUS_COLOR[a.status] || 0xffc94d);
  }

  // a finished agent was continued (e.g. SendMessage): send the hero back to its guild
  resume() {
    const { world } = this.ctx;
    this.doneAt = null; this.returning = false; this.reported = false; this.flag.visible = false;
    clearTimeout(this.leaveTimer);
    this.hero.speed = 120;
    const g = iso(world.gate[0], world.gate[1]);
    let from = world.gate;
    if (this.hero.c.alpha < 0.5) { this.hero.at(g.x, g.y); this.hero.c.alpha = 0; } // it had already gone home
    else { const c = unIso(this.hero.c.x, this.hero.c.y); from = [Math.round(c.gx), Math.round(c.gy)]; } // turn around mid-walk
    const path = world.findPath(from, this.lot.stand);
    this.hero.walkTo(path ? cellPts(path) : [this.standPt], () => { this.hero.facing = 1; });
  }

  leave() {
    // hero celebrates, then walks back to the citadel to report
    const { world, fx } = this.ctx;
    this.jump = 2;
    fx.emit(this.front.x, this.front.y - 90, { n: 26, kind: 'coin', speed: 200, up: 260, size: 5.5, life: 1.4 });
    fx.emit(this.front.x, this.front.y - 90, { n: 16, kind: 'star', color: 0xffe066, speed: 220, up: 200, size: 6, life: 1.2 });
    fx.ring(this.center.x, this.center.y, 0x7ee06a, 150);
    clearTimeout(this.leaveTimer);
    this.leaveTimer = setTimeout(() => {
      if (this.dead || !this.doneAt) return;
      const path = world.findPath(this.lot.stand, world.gate);
      this.returning = true; this.bubble.visible = false;
      this.hero.speed = 95;
      this.hero.walkTo(path ? cellPts(path) : [iso(world.gate[0], world.gate[1])], () => { this.reported = true; });
    }, 2200);
  }

  fx(kind, cat) {
    const { fx } = this.ctx;
    const h = this.hero.c, top = { x: this.front.x, y: this.front.y + this.roofY * 0.7 };
    if (kind === 'tool') {
      this.jump = 1;
      switch (cat) {
        case 'forge': fx.emit(h.x - 8, h.y - 30, { n: 14, color: 0xffa23a, speed: 150, up: 80, size: 2.2, life: 0.6 }); fx.emit(h.x - 8, h.y - 30, { n: 2, kind: 'glow', color: 0xff8a2a, speed: 20, up: 10, size: 12, gravity: 0, life: 0.4 }); break;
        case 'brew': fx.emit(top.x, top.y, { n: 4, kind: 'smoke', color: 0xb6f58c, speed: 25, up: 30, size: 14, gravity: -50, life: 1.6 }); break;
        case 'scout': fx.emit(h.x, h.y - 40, { n: 8, kind: 'star', color: 0x9fe3ff, speed: 70, up: 60, size: 4.5, gravity: 40, life: 0.9 }); break;
        case 'messenger': fx.emit(h.x, h.y - 50, { n: 5, kind: 'leaf', color: 0xffffff, speed: 160, up: 80, size: 4, gravity: -30, life: 1.4, spread: 1.2 }); break;
        case 'summon': fx.ring(this.center.x, this.center.y, 0xffd34d, 110); break;
        case 'trade': fx.emit(h.x, h.y - 30, { n: 8, kind: 'coin', speed: 110, up: 150, size: 4.5, life: 1 }); break;
        default: fx.emit(h.x, h.y - 30, { n: 6, kind: 'glow', color: 0xdddddd, speed: 70, up: 50, size: 6, life: 0.6 });
      }
      this.bubble.pop = Math.min(this.bubble.pop, 0.6);
    } else if (kind === 'error') {
      fx.emit(h.x, h.y - 30, { n: 6, kind: 'smoke', color: 0x442222, speed: 30, up: 20, size: 14, gravity: -40, life: 1.2 });
    } else if (kind === 'whisper') {
      fx.emit(h.x, h.y - 40, { n: 16, kind: 'glow', color: 0x9fd8ff, speed: 110, up: 70, size: 8, gravity: 20, life: 1.1 });
      fx.ring(h.x, h.y, 0x8fd3ff, 70);
    }
  }

  tick(dt, t, zoom) {
    const { fx } = this.ctx;
    // hero fades in at the gate
    if (this.hero.c.alpha < 1 && !this.returning) this.hero.c.alpha = Math.min(1, this.hero.c.alpha + dt * 2.5);
    if (this.returning && this.reported) { this.hero.c.alpha = Math.max(0, this.hero.c.alpha - dt * 2); }
    // building rises when the hero arrives
    if (this.buildT < 0) { this.buildT += dt; if (this.buildT >= 0 && !this.arrived) this.buildT = 0; }
    if (this.buildT >= 0 && this.buildT < 1) {
      const was = this.buildT; this.buildT = Math.min(1, this.buildT + dt * 1.6);
      if (was === 0) { fx.emit(this.center.x, this.center.y, { n: 18, kind: 'smoke', color: 0xe6d3a8, speed: 90, up: 30, size: 16, gravity: -10, life: 1.1 }); }
      const k = easeOutBack(this.buildT);
      this.building.scale.set(this.bScale * (0.9 + 0.1 * k), this.bScale * k);
    }
    this.hero.update(dt, t);
    if (!this.hero.moving && !this.returning) {
      this.jump = Math.max(0, this.jump - dt * 3);
      const working = this.agent.status !== 'done';
      const hop = this.jump > 0 ? Math.sin((1 - (this.jump % 1)) * Math.PI) * (this.jump > 1 ? 24 : 8) : 0;
      this.hero.body.y = -hop - (working && this.agent.currentTool ? Math.abs(Math.sin(t * 7 + this.hero.phase)) * 2.5 : 0);
      this.hero.idleLean = working && this.agent.currentTool ? Math.sin(t * 8) * 0.05 : 0;
    }
    // chimney smoke while working
    this.puffT -= dt;
    if (this.agent.status === 'working' && this.buildT >= 1 && this.puffT <= 0) {
      this.puffT = this.agent.currentTool ? 0.45 : 1.4;
      fx.emit(this.front.x + 10, this.front.y + this.roofY * 0.92, { n: 1, kind: 'smoke', color: 0xf4f0e8, speed: 10, up: 18, size: 9, gravity: -26, life: 2.2, spread: 0.5 });
    }
    // done banner
    if (this.agent.status === 'done' && this.buildT >= 1) {
      const f = this.flag; f.visible = true; f.clear();
      const x = this.front.x + 18, y = this.front.y + this.roofY * 0.86;
      f.rect(x - 1.5, y - 34, 3, 40).fill(0x5a3417);
      const wv = (i) => Math.sin(t * 5 - i * 0.8) * 2.5 * (i / 6);
      f.poly([x + 1.5, y - 34 + wv(0), x + 12, y - 33 + wv(3), x + 26, y - 31 + wv(6), x + 26, y - 19 + wv(6), x + 12, y - 21 + wv(3), x + 1.5, y - 22 + wv(0)]).fill(0x5fc14a).stroke({ width: 1.2, color: 0x23440f });
      f.star(x + 14, y - 27 + wv(3), 5, 3.4, 1.5).fill(0xffe066);
      f.zIndex = this.front.y + 1;
    }
    // labels follow, counter-scaled with zoom
    const sc = Math.min(1.5, Math.max(0.75, 1 / zoom));
    this.plate.position.set(this.front.x, this.front.y + this.roofY * this.building.scale.y / this.bScale - 26);
    this.plate.scale.set(sc);
    this.plate.alpha = this.buildT >= 0.6 ? Math.min(1, this.plate.alpha + dt * 3) : 0;
    const h = this.hero.c;
    this.bubble.position.set(h.x + 10, h.y - 76 + Math.sin(t * 3 + this.hero.phase) * 2.5);
    if (this.bubble.pop < 1) this.bubble.pop = Math.min(1, this.bubble.pop + dt * 5);
    this.bubble.scale.set(easeOutBack(this.bubble.pop) * sc * 0.95);
    if (this.returning) this.bubble.visible = false;
    this.refreshPlate();
    this.plate.zIndex = this.front.y + (this.hovered || this.ctx.selectedId === this.id ? 1e5 : 0);
    this.bubble.zIndex = h.y + 2e5;
    if (this.agent.status === 'done' && !this.hovered && this.ctx.selectedId !== this.id) this.plate.alpha = Math.min(this.plate.alpha, 0.6);
    const hl = this.hovered || this.ctx.selectedId === this.id;
    this.building.tint = hl ? 0xfff3d6 : this.agent.status === 'done' ? 0xd8d2c8 : 0xffffff;
  }

  destroy() {
    this.dead = true; clearTimeout(this.leaveTimer);
    this.ctx.world.releaseLot(this.lot);
    this.ctx.fx.emit(this.center.x, this.center.y, { n: 16, kind: 'smoke', color: 0xe6d3a8, speed: 80, up: 30, size: 16, gravity: -10, life: 1 });
    this.building.destroy(); this.flag.destroy(); this.hero.destroy();
    this.plate.destroy({ children: true }); this.bubble.destroy({ children: true });
  }
}
