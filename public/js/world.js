// The city: layout, painted ground, buildings, nature, mountains, cliffs, sea and pathfinding.
import { Graphics, Sprite, TilingSprite, Matrix, BlurFilter } from '/vendor/pixi.mjs';
import { TW, TH, R, iso } from './config.js';
import * as T from './textures.js';

const S = 2 * R + 1;
export const CLIFF_HEIGHT = 110;
export const idx = (x, y) => (x + R) + (y + R) * S;
export const inside = (x, y) => Math.abs(x) <= R && Math.abs(y) <= R;
const m = (x, y) => Math.max(Math.abs(x), Math.abs(y));
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// sprite display sizes (px at zoom 1). w = width, h = height
export const SIZE = {
  citadel: { w: 470 }, temple: { w: 330 }, tavern: { w: 205 }, library: { w: 190 }, watchtower: { w: 118 }, windmill: { w: 190 },
  cottage: { w: 168 }, townhouse: { w: 150 }, well: { w: 82 }, stall_red: { w: 132 }, stall_blue: { w: 132 }, ruins: { w: 205 }, fountain: { w: 150 },
  forge: { w: 205 }, magetower: { w: 140 }, apothecary: { w: 200 }, workshop: { w: 200 }, lodge: { w: 200 }, barracks: { w: 195 }, outpost: { w: 160 }, stage: { w: 172 },
  oak: { h: 132 }, pine: { h: 124 }, birch: { h: 122 }, cherry: { h: 116 }, maple: { h: 116 }, willow: { h: 122 }, bush: { w: 46 }, bush_flower: { w: 48 }, pine_small: { h: 62 },
  boulder: { w: 56 }, rocks: { w: 42 }, crystals: { w: 48 }, log: { w: 58 }, mushrooms: { w: 28 }, flowers: { w: 38 }, stump: { w: 34 }, haystack: { w: 52 }, crates: { w: 48 },
  mountain_big: { w: 470 }, mountain_wide: { w: 520 }, hill: { w: 300 }, cave: { w: 340 },
};

export class World {
  constructor(layers, art) {
    this.L = layers;           // { sea, groundGrid, groundScreen, overlay, world }
    this.art = art;
    this.kind = new Array(S * S).fill('grass');
    this.block = new Uint8Array(S * S);       // 1 = not walkable
    this.decorAt = new Map();                 // idx -> sprite (soft, removable)
    this.buildings = [];
    this.pois = [];
    this.zones = {};
    this.lots = [];
    this.layout();
  }

  tex(group, name) { return this.art[group]?.[name]; }

  // ---------------------------------------------------------------- layout
  layout() {
    const K = this.kind;
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
      const i = idx(x, y), mm = m(x, y);
      if (x <= -24 || y <= -24) { K[i] = 'rock'; continue; }
      if (mm <= 5) K[i] = 'plaza';
      else if (mm === 9 || mm === 10 || mm === 17 || mm === 18) K[i] = 'road';
      else if ((Math.abs(x) <= 1 && Math.abs(y) >= 6 && Math.abs(y) <= 24) || (Math.abs(y) <= 1 && Math.abs(x) >= 6 && Math.abs(x) <= 24)) K[i] = 'road';
      else if (mm >= 6 && mm <= 8) K[i] = 'garden';
    }
    // lake (bottom corner)
    this.lake = { cx: 21.2, cy: 21.2, r: 3.4 };
    for (let y = 17; y <= R; y++) for (let x = 17; x <= R; x++) if (Math.hypot(x - this.lake.cx, y - this.lake.cy) < this.lake.r && K[idx(x, y)] !== 'road') K[idx(x, y)] = 'water';
    // Reserve the spillway from the lake to the south-east cliff.
    for (let y = 21; y <= 23; y++) for (let x = 23; x <= R; x++) K[idx(x, y)] = 'water';
    // fields + pasture (right corner)
    this.fields = [[19, -23, 24, -20], [8, -23, 14, -20], [19, -15, 24, -13], [-8, -23, -3, -20]];
    for (const [x0, y0, x1, y1] of this.fields) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) K[idx(x, y)] = 'field';
    this.zones.pasture = [19.5, -10.5, 24, -3.5];
    this.zones.forest = [[-24, 3, -19.5, 24], [-18, 19.5, -3, 24]];
    this.zones.plaza = [-5, -5, 5, 5];
    for (let i = 0; i < K.length; i++) if (K[i] === 'rock' || K[i] === 'water') this.block[i] = 1;

    // agent lots on band A (ordered by how visible they are)
    const order = [[13, 5], [5, 13], [13, -5], [-5, 13], [13, 10], [10, 13], [-13, 5], [5, -13], [13, -10], [-10, 13], [-13, -5], [-5, -13], [-13, 10], [10, -13], [-13, -10], [-10, -13]];
    for (const [cx, cy] of order) {
      let stand, spur;
      if (cx === 13) { stand = [15, cy]; spur = [11, cy]; }
      else if (cy === 13) { stand = [cx, 15]; spur = [cx, 11]; }
      else if (cx === -13) { stand = [-11, cy]; spur = [-11, cy]; }
      else { stand = [cx, -11]; spur = [cx, -11]; }
      this.addLot(cx, cy, stand, spur);
    }

    // The two cliff walks meet the outer ring at the avenues, at a garden
    // lane between the guilds, and at the market squares beside the lake.
    // Append these plots after the 16 used for shared island projections.
    for (let along = -1; along <= 17; along++) {
      for (let out = 19; out <= R; out++) {
        if (along >= 13) K[idx(out, along)] = K[idx(along, out)] = 'plaza';
        else if (out === R || along <= 1 || along === 7) K[idx(out, along)] = K[idx(along, out)] = 'road';
      }
    }
    for (const along of [10, 3]) {
      this.addLot(along, 24, [along + 1, R], [along + 2, 24]);
      this.addLot(24, along, [R, along + 1], [24, along + 2]);
      for (let out = 23; out <= 25; out++) {
        K[idx(along + 2, out)] = K[idx(out, along + 2)] = 'path';
      }
    }
  }

  addLot(cx, cy, stand, spur) {
    this.lots.push({ cx, cy, f: 3, stand, spur, agent: null });
    for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) this.kind[idx(x, y)] = 'lot';
    this.kind[idx(...spur)] = 'path';
  }

  // ---------------------------------------------------------------- ground
  buildGround() {
    const g = this.L.groundGrid;
    g.setFromMatrix(new Matrix(TW / 2, TH / 2, -TW / 2, TH / 2, 0, 0));
    const span = S, o = -R - 0.5;
    const tiled = (texture, scale, alpha = 1) => {
      const t = new TilingSprite({ texture, width: span * 64, height: span * 64 });
      t.scale.set(1 / 64); t.position.set(o, o); t.tileScale.set(scale); t.alpha = alpha;
      g.addChild(t); return t;
    };
    const maskOf = (pred, grow = 0) => {
      const mk = new Graphics();
      for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) if (pred(this.kind[idx(x, y)], x, y)) mk.rect(x - 0.5 - grow, y - 0.5 - grow, 1 + grow * 2, 1 + grow * 2);
      mk.fill(0xffffff); g.addChild(mk); return mk;
    };
    this.tx = { grass: T.grassTexture(), blotch: T.blotchTexture(), cobble: T.cobbleTexture(), flag: T.flagstoneTexture(), dirt: T.dirtTexture(), field: T.fieldTexture(), rock: T.rockTexture() };

    tiled(this.tx.grass, 1);
    tiled(this.tx.blotch, 3.2, 0.6);
    // garden: slightly lusher tint
    const garden = new Graphics(); garden.rect(-8.5, -8.5, 17, 17).fill({ color: 0xa8e070, alpha: 0.08 }); g.addChild(garden);

    const rock = tiled(this.tx.rock, 0.9); rock.mask = maskOf((k) => k === 'rock');
    const dirt = tiled(this.tx.dirt, 1); dirt.mask = maskOf((k) => k === 'lot' || k === 'path');
    const field = tiled(this.tx.field, 1.2); field.mask = maskOf((k) => k === 'field');
    const cob = tiled(this.tx.cobble, 1); cob.mask = maskOf((k) => k === 'road');
    const flag = tiled(this.tx.flag, 1.4); flag.mask = maskOf((k) => k === 'plaza');

    // curbs along road/plaza edges
    const curb = new Graphics();
    const paved = (k) => k === 'road' || k === 'plaza';
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
      const k = this.kind[idx(x, y)]; if (!paved(k)) continue;
      const nb = (dx, dy) => inside(x + dx, y + dy) && paved(this.kind[idx(x + dx, y + dy)]);
      if (!nb(-1, 0)) curb.moveTo(x - 0.5, y - 0.5).lineTo(x - 0.5, y + 0.5);
      if (!nb(1, 0)) curb.moveTo(x + 0.5, y - 0.5).lineTo(x + 0.5, y + 0.5);
      if (!nb(0, -1)) curb.moveTo(x - 0.5, y - 0.5).lineTo(x + 0.5, y - 0.5);
      if (!nb(0, 1)) curb.moveTo(x - 0.5, y + 0.5).lineTo(x + 0.5, y + 0.5);
    }
    curb.stroke({ width: 0.09, color: 0x5a5144, alpha: 0.75 });
    g.addChild(curb);
    // soft grass shading next to roads
    const shade = new Graphics();
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) if (paved(this.kind[idx(x, y)])) shade.rect(x - 0.62, y - 0.62, 1.24, 1.24);
    shade.fill({ color: 0x2c4a1c, alpha: 0.16 }); shade.filters = [new BlurFilter({ strength: 4, quality: 2 })];
    g.addChildAt(shade, 2);

    // lot borders (stone kerb)
    const lotB = new Graphics();
    for (const l of this.lots) lotB.roundRect(l.cx - 1.55, l.cy - 1.55, 3.1, 3.1, 0.25);
    lotB.stroke({ width: 0.1, color: 0x7d6a52, alpha: 0.8 }); g.addChild(lotB);

    // building shadows (light from upper-left → shadows fall toward +gx)
    this.shadows = new Graphics(); this.shadows.filters = [new BlurFilter({ strength: 7, quality: 3 })];
    g.addChild(this.shadows);
  }

  addShadow(cx, cy, f) { this.shadows.roundRect(cx - f / 2 + 0.45, cy - f / 2 + 0.1, f * 0.95, f * 0.9, 0.6).fill({ color: 0x1b2a10, alpha: 0.32 }); }

  buildEdges() {
    const sc = this.L.cliffs;
    const Lc = iso(-R - 0.5, R + 0.5), B = iso(R + 0.5, R + 0.5), Rc = iso(R + 0.5, -R - 0.5), Tc = iso(-R - 0.5, -R - 0.5);
    const H = CLIFF_HEIGHT;
    // cliff faces
    const faceL = new Graphics().poly([Lc.x, Lc.y, B.x, B.y, B.x, B.y + H, Lc.x, Lc.y + H]).fill(0xffffff);
    const faceR = new Graphics().poly([B.x, B.y, Rc.x, Rc.y, Rc.x, Rc.y + H, B.x, B.y + H]).fill(0xffffff);
    const mk = (mask, tint, side) => {
      const t = new TilingSprite({ texture: this.art.textures.cliff, width: Rc.x, height: H });
      t.setFromMatrix(new Matrix(side, -.5, 0, 1, 0, B.y));
      t.tileScale.set(.52, .61);
      t.tilePosition.set(27, 52);
      t.tint = tint; t.mask = mask; sc.addChild(mask, t);
    };
    mk(faceL, 0xcbd1dc, -1); mk(faceR, 0x909bbc, 1);
    const ao = new Graphics();
    ao.poly([Lc.x, Lc.y, B.x, B.y, B.x, B.y + 26, Lc.x, Lc.y + 26]).fill({ color: 0x000000, alpha: 0.25 });
    ao.poly([B.x, B.y, Rc.x, Rc.y, Rc.x, Rc.y + 26, B.x, B.y + 26]).fill({ color: 0x000000, alpha: 0.35 });
    sc.addChild(ao);
    // Broken turf and trailing ivy soften the line where the grass meets the rock.
    const lip = new Graphics(), rnd = rng(117);
    for (const side of [-1, 1]) {
      for (let x = 0; x < Rc.x; x += 6) {
        const y = B.y - x / 2;
        const size = 5 + rnd() * 5;
        lip.circle(side * x, y + 4, size).fill(0x38562b);
        lip.circle(side * x, y, size).fill(rnd() < 0.5 ? 0x69ae42 : 0x619f37);
        if (rnd() < 0.09) {
          const length = 6 + rnd() * 36;
          for (let d = 5; d < length; d += 4) {
            lip.circle(side * x + Math.sin(d) * 3, y + d, 5 - d / 13).fill(rnd() < 0.5 ? 0x518131 : 0x6fa93d);
          }
        }
      }
    }
    this.L.groundTop.addChild(lip);
    this.buildCliffWalks();
    // back edges: low rock lip so gaps between mountains read as land's end
    const back = new Graphics();
    back.poly([Tc.x, Tc.y, Rc.x, Rc.y, Rc.x, Rc.y + 30, Tc.x, Tc.y + 30]).fill(0x6b5038);
    back.poly([Lc.x, Lc.y, Tc.x, Tc.y, Tc.x, Tc.y + 30, Lc.x, Lc.y + 30]).fill(0x7d5e42);
    sc.addChildAt(back, 0);
  }

  buildCliffWalks() {
    // Rope rails run along the very edge, stopping short of the ferry stairs.
    const rails = new Graphics();
    for (const side of [-1, 1]) {
      const accent = side < 0 ? 0xcf4342 : 0x26889b;
      const end = side < 0 ? 14.5 : 16.5;
      for (let t = -1.5; t <= end; t += 2) {
        const { x, y } = side < 0 ? iso(t, R + .45) : iso(R + .45, t);
        if (t < end) {
          const dx = -side * TW;
          rails.moveTo(x, y - 14).quadraticCurveTo(x + dx / 2, y + 12, x + dx, y + TH - 14)
            .stroke({ width: 5, color: 0x533229 })
            .moveTo(x, y - 15).quadraticCurveTo(x + dx / 2, y + 11, x + dx, y + TH - 15)
            .stroke({ width: 2, color: 0xffdb91 });
          for (const u of [.25, .5, .75]) {
            const px = x + u * dx, py = y - 13 + u * TH + 20 * u * (1 - u);
            rails.poly([px - 6, py + side * 3, px + 6, py - side * 3, px, py + 13])
              .fill(u === .5 ? 0xffcf65 : accent).stroke({ color: 0x55342e, width: 1 });
          }
        }
        rails.roundRect(x - 4, y - 21, 8, 24, 2).fill(0x814a2a).stroke({ color: 0x412526, width: 1.5 })
          .rect(x - 3, y - 19, 2, 20).fill(0xbd7943)
          .ellipse(x, y - 21, 4.5, 2.5).fill(0xffcc77).stroke({ color: 0x412526, width: 1.5 });
      }
    }
    this.L.groundTop.addChild(rails);
  }

  // ---------------------------------------------------------------- sprites
  sprite(group, name, { w, h, ax = 0.5, ay = 1 } = {}) {
    const tex = this.tex(group, name); if (!tex) return null;
    const s = new Sprite(tex); s.anchor.set(ax, ay);
    const sz = SIZE[name] || {};
    const W = w ?? sz.w, Hh = h ?? sz.h;
    s.scale.set(W ? W / tex.width : Hh / tex.height);
    return s;
  }

  placeBuilding(group, name, cx, cy, f, { lift = 6, walkable = false, poi = null, kindOverride = null } = {}) {
    const s = this.sprite(group, name); if (!s) return null;
    const p = iso(cx + f / 2, cy + f / 2);
    s.position.set(p.x, p.y + lift);
    s.zIndex = p.y;
    this.L.world.addChild(s);
    const half = (f - 1) / 2;
    for (let y = Math.ceil(cy - half); y <= Math.floor(cy + half); y++) for (let x = Math.ceil(cx - half); x <= Math.floor(cx + half); x++) {
      if (!inside(x, y)) continue;
      const i = idx(x, y);
      if (!walkable) this.block[i] = 1;
      this.kind[i] = kindOverride || (this.kind[i] === 'lot' ? 'lot' : 'building');
      this.clearDecor(x, y);
    }
    this.addShadow(cx, cy, f);
    const b = { group, name, cx, cy, f, sprite: s };
    this.buildings.push(b);
    if (poi) this.pois.push({ ...poi, name });
    return b;
  }

  placeCity() {
    const P = (g, n, cx, cy, f, poi, o) => this.placeBuilding(g, n, cx, cy, f, { poi, ...o });
    // centre
    this.citadel = P('buildings', 'citadel', 0, 0, 7, null, { lift: 10 });
    this.gate = [0, 5];
    P('buildings', 'fountain', 4, 4, 2, { x: 5, y: 6, icon: 'trade', what: 'tosses a coin in the fountain' });
    P('buildings', 'stall_red', 4, -3, 2, { x: 6, y: -3, icon: 'trade', what: 'is haggling over fruit' });
    P('buildings', 'stall_blue', -3, 4, 2, { x: -3, y: 6, icon: 'trade', what: 'is browsing pottery' });
    // band A corners
    P('buildings', 'tavern', 13, 13, 3, { x: 15, y: 13, icon: 'brew', what: 'is having an ale' });
    P('buildings', 'library', -13, -13, 3, { x: -11, y: -11, icon: 'scroll', what: 'is reading old scrolls' });
    P('buildings', 'townhouse', 13, -13, 3, { x: 15, y: -13 });
    P('buildings', 'cottage', -13, 13, 3, { x: -13, y: 15 });
    // ancient quarter (top corner)
    P('buildings', 'temple', -21, -21, 5, { x: -18, y: -20, icon: 'scroll', what: 'prays at the temple' }, { lift: 8 });
    P('buildings', 'ruins', -21, -12, 3, { x: -19, y: -12, icon: 'scout', what: 'studies the ruins' });
    P('buildings', 'ruins', -12, -21, 3, { x: -12, y: -19, icon: 'scout', what: 'studies the ruins' });
    P('buildings', 'watchtower', -21, -5, 2, { x: -19, y: -4, icon: 'scout', what: 'keeps watch' });
    // farm (right corner)
    P('buildings', 'windmill', 21, -17, 3, { x: 19, y: -17, icon: 'tinker', what: 'is grinding flour' });
    // Homes and stalls facing the two waterfront squares.
    P('buildings', 'townhouse', 21, 11, 3, { x: 19, y: 11 });
    P('buildings', 'cottage', 21, 4, 3, { x: 19, y: 4 });
    P('buildings', 'well', 21, 16, 1, { x: 21, y: 15, icon: 'brew', what: 'draws water from the well' });
    P('buildings', 'stall_blue', 24, 16, 2, { x: 24, y: 14, icon: 'trade', what: 'barters for sea glass' });
    P('buildings', 'cottage', 11, 21, 3, { x: 11, y: 19 });
    P('buildings', 'townhouse', 4, 21, 3, { x: 4, y: 19 });
    P('buildings', 'stall_red', 15, 21, 2, { x: 15, y: 23, icon: 'trade', what: 'sells fresh fish' });
    this.pois.push({ x: 16, y: 25, icon: 'messenger', what: 'collects letters from the ferry', name: 'harbor' });
    this.pois.push({ x: 26, y: 7, icon: 'scout', what: 'watches for returning ships', name: 'lookout' });
    // forest edge
    P('buildings', 'cottage', -5, 21, 3, { x: -5, y: 19 });
    P('buildings', 'well', -20, 2, 1, { x: -19, y: 3, icon: 'brew', what: 'draws water' });
    // other POIs
    this.pois.push({ x: 0, y: -23, icon: 'forge', what: 'is mining crystals', name: 'cave' });
    this.pois.push({ x: 21, y: 17, icon: 'trade', what: 'is fishing', name: 'lake' });
    this.pois.push({ x: 17, y: 21, icon: 'trade', what: 'is fishing', name: 'lake' });
    for (const [x0, y0, x1, y1] of this.fields) this.pois.push({ x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2), icon: 'tinker', what: 'tends the crops', name: 'field', field: [x0, y0, x1, y1] });
  }

  placeMountains() {
    const W = this.L.world;
    const add = (name, gx, gy, w, z = -1000) => {
      const s = this.sprite('terrain', name, { w }); if (!s) return;
      const p = iso(gx, gy); s.position.set(p.x, p.y + 30); s.zIndex = p.y + z; W.addChild(s);
    };
    // back-right edge (y = -R), left → right
    const right = [['mountain_wide', -20], ['mountain_big', -13], ['hill', -7], ['cave', 0.5], ['mountain_wide', 8], ['mountain_big', 15], ['hill', 22]];
    for (const [n, x] of right) add(n, x, -R + 1, SIZE[n].w * (0.95 + ((x * 7) % 5) / 40));
    // back-left edge (x = -R)
    const left = [['mountain_big', -19], ['mountain_wide', -11], ['hill', -4], ['mountain_big', 3], ['mountain_wide', 11], ['hill', 18], ['hill', 24]];
    for (const [n, y] of left) add(n, -R + 1, y, SIZE[n].w * (0.95 + ((y * 5) % 5) / 40));
    add('mountain_big', -R + 2, -R + 2, 600, -1200);
    this.caveMouth = [0, -23];
  }

  placeNature() {
    const rnd = rng(1234);
    const W = this.L.world;
    const put = (name, x, y, jitter = 0.35, opts = {}) => {
      const i = idx(x, y);
      if (!inside(x, y) || this.decorAt.has(i)) return;
      const k = this.kind[i];
      if (!['grass', 'garden', 'rock'].includes(k) && !opts.anyKind) return;
      const s = this.sprite('nature', name); if (!s) return;
      const p = iso(x + (rnd() - 0.5) * jitter, y + (rnd() - 0.5) * jitter);
      s.position.set(p.x, p.y + 4); s.zIndex = p.y;
      if (opts.scale) s.scale.set(s.scale.x * opts.scale);
      if (rnd() < 0.5) s.scale.x *= -1;
      s.sway = rnd() * 6; s.isTree = /oak|pine|birch|cherry|maple|willow/.test(name);
      W.addChild(s);
      this.decorAt.set(i, s);
      if (s.isTree || /boulder|log|haystack|crates/.test(name)) this.block[i] = 1;
    };
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    // forest
    for (const [x0, y0, x1, y1] of this.zones.forest) for (let y = Math.ceil(y0); y <= y1; y++) for (let x = Math.ceil(x0); x <= x1; x++) {
      const r = rnd();
      if (r < 0.42) put(pick(['pine', 'pine', 'oak', 'birch', 'maple', 'pine_small']), x, y, 0.6);
      else if (r < 0.52) put(pick(['bush', 'mushrooms', 'log', 'stump', 'flowers', 'bush_flower']), x, y, 0.6);
    }
    // foot of the mountains
    for (let t = -23; t <= 24; t++) {
      if (rnd() < 0.55) put(pick(['pine', 'pine_small', 'boulder', 'rocks']), t, -23, 0.5);
      if (rnd() < 0.55) put(pick(['pine', 'pine_small', 'boulder', 'rocks']), -23, t, 0.5);
    }
    put('crystals', 3, -23); put('crystals', -3, -22); put('rocks', 2, -22); put('crystals', -22, -8); put('boulder', -22, 8);
    // garden ring around the plaza
    for (const [x, y] of [[7, 3], [-7, -7], [7, -7], [-7, 7]]) put('cherry', x, y, 0.1);
    for (let t = -8; t <= 8; t += 2) for (const [x, y] of [[t, 7], [7, t], [t, -7], [-7, t]]) if (Math.abs(t) > 2 && Math.abs(t) < 7 && rnd() < 0.8) put(pick(['bush_flower', 'bush', 'flowers']), x, y, 0.25);
    // lake shore
    put('willow', 18, 23, 0.2); put('cherry', 24, 18, 0.2); put('willow', 23, 25, 0.2); put('flowers', 18, 18); put('rocks', 23, 17);
    // farm dressing
    for (const [x0, y0, x1, y1] of this.fields) for (let k = 0; k < 2; k++) {
      const x = Math.round(x0 + rnd() * (x1 - x0)), y = Math.round(y0 + rnd() * (y1 - y0));
      put('haystack', x, y, 0.2, { anyKind: true });
    }
    put('crates', 22, -12); put('haystack', 23, -11);
    // Freight at the ferry and flowers flanking the lanes to the water.
    for (const [x, y] of [[13, 24], [13, 25], [14, 25], [23, 17]]) put('crates', x, y, .15, { anyKind: true });
    for (const [out, along, name] of [[21, 8, 'cherry'], [24, 6, 'bush_flower'], [24, 8, 'bush'], [25, 8, 'flowers']]) {
      put(name, along, out, .15);
      put(name, out, along, .15);
    }
    // scattered across open land
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) {
      const k = this.kind[idx(x, y)]; if (k !== 'grass') continue;
      const mm = m(x, y), r = rnd();
      if (mm >= 19 && r < 0.11) put(pick(['oak', 'pine', 'birch', 'maple', 'cherry', 'bush', 'flowers', 'boulder']), x, y, 0.6);
      else if (mm >= 11 && mm <= 16 && r < 0.07) put(pick(['bush', 'bush_flower', 'flowers', 'oak', 'birch', 'rocks']), x, y, 0.5);
    }
    // Random trees and haystacks must not occupy a villager's destination.
    for (const { x, y } of this.pois) this.clearDecor(x, y);
    for (const { stand } of this.lots) this.clearDecor(...stand);
  }

  clearDecor(x, y) {
    const i = idx(x, y), s = this.decorAt.get(i);
    if (s) { s.destroy(); this.decorAt.delete(i); this.block[i] = this.kind[i] === 'rock' || this.kind[i] === 'water' ? 1 : 0; }
  }

  // stakes on empty lots
  placeLotMarkers() {
    for (const l of this.lots) {
      const g = new Graphics();
      for (const [dx, dy] of [[-1.4, -1.4], [1.4, -1.4], [1.4, 1.4], [-1.4, 1.4]]) {
        const p = iso(l.cx + dx, l.cy + dy), q = iso(l.cx, l.cy);
        g.rect(p.x - q.x - 2, p.y - q.y - 16, 4, 16).fill(0x7a4a22).stroke({ width: 1, color: 0x3b2410 });
      }
      const pts = [[-1.4, -1.4], [1.4, -1.4], [1.4, 1.4], [-1.4, 1.4], [-1.4, -1.4]].map(([dx, dy]) => { const p = iso(l.cx + dx, l.cy + dy), q = iso(l.cx, l.cy); return [p.x - q.x, p.y - q.y - 12]; });
      g.moveTo(...pts[0]); for (const p of pts.slice(1)) g.lineTo(...p); g.stroke({ width: 1.2, color: 0xe8d7b0, alpha: 0.8 });
      const c = iso(l.cx, l.cy); g.position.set(c.x, c.y); g.zIndex = c.y; g.alpha = 0.9;
      this.L.world.addChild(g); l.marker = g;
    }
  }

  // ---------------------------------------------------------------- lots
  claimLot(agentId) {
    let lot = this.lots.find((l) => !l.agent);
    if (!lot) lot = this.makeOverflowLot();
    if (!lot) return null;
    lot.agent = agentId;
    if (lot.marker) lot.marker.visible = false;
    for (let y = lot.cy - 1; y <= lot.cy + 1; y++) for (let x = lot.cx - 1; x <= lot.cx + 1; x++) { this.clearDecor(x, y); this.block[idx(x, y)] = 1; }
    return lot;
  }
  releaseLot(lot) {
    lot.agent = null;
    if (lot.marker) lot.marker.visible = true;
    for (let y = lot.cy - 1; y <= lot.cy + 1; y++) for (let x = lot.cx - 1; x <= lot.cx + 1; x++) this.block[idx(x, y)] = 0;
  }
  hasRoom() { return this.lots.some((l) => !l.agent) || this.lots.filter((l) => l.overflow).length < 14; }
  makeOverflowLot() {
    if (this.lots.filter((l) => l.overflow).length >= 14) return null;
    const cands = [];
    for (let y = -22; y <= 22; y++) for (let x = -22; x <= 22; x++) {
      if (m(x, y) < 20 && m(x, y) !== 13) continue;
      let ok = true;
      for (let yy = y - 2; yy <= y + 2 && ok; yy++) for (let xx = x - 2; xx <= x + 2; xx++) { if (!inside(xx, yy)) { ok = false; break; } const k = this.kind[idx(xx, yy)]; if (!['grass', 'garden'].includes(k)) { ok = false; break; } }
      if (ok) cands.push([x, y]);
    }
    if (!cands.length) return null;
    cands.sort((a, b) => (b[0] + b[1]) - (a[0] + a[1]));
    const [cx, cy] = cands[0];
    for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) this.kind[idx(x, y)] = 'lot';
    // Open a corridor alongside the plot to the ring road in the dense
    // coastal forest. The next overflow lot can still fill the other side.
    const stand = [cx + 2, cy];
    this.clearDecor(...stand);
    for (let y = cy - 1; y > 18; y--) this.clearDecor(stand[0], y);
    const lot = { cx, cy, f: 3, stand, spur: stand, agent: null, overflow: true };
    this.lots.push(lot);
    return lot;
  }

  // ---------------------------------------------------------------- pathfinding (Dijkstra on cells)
  cost(i) {
    if (this.block[i]) return 0;
    const k = this.kind[i];
    return k === 'road' || k === 'plaza' || k === 'path' ? 1 : k === 'field' ? 5 : k === 'lot' ? 2 : 2.6;
  }
  findPath(from, to) {
    // Match the heap's double precision or the stale-entry check can drop valid paths.
    const N = S * S, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
    const start = idx(from[0], from[1]), goal = idx(to[0], to[1]);
    const heap = [[0, start]]; dist[start] = 0;
    const push = (d, i) => { heap.push([d, i]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let s = c; if (l < heap.length && heap[l][0] < heap[s][0]) s = l; if (r < heap.length && heap[r][0] < heap[s][0]) s = r; if (s === c) break; [heap[s], heap[c]] = [heap[c], heap[s]]; c = s; } } return top; };
    while (heap.length) {
      const [d, i] = pop();
      if (i === goal) break;
      if (d > dist[i]) continue;
      const x = (i % S) - R, y = Math.floor(i / S) - R;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const nx = x + dx, ny = y + dy; if (!inside(nx, ny)) continue;
        const j = idx(nx, ny);
        let c = this.cost(j);
        if (!c && j !== goal) continue; if (!c) c = 2;
        if (dx && dy) { if (!this.cost(idx(x + dx, y)) || !this.cost(idx(x, y + dy))) continue; c *= 1.414; }
        const nd = d + c;
        if (nd < dist[j]) { dist[j] = nd; prev[j] = i; push(nd, j); }
      }
    }
    if (prev[goal] === -1 && goal !== start) return null;
    const cells = [];
    for (let i = goal; i !== -1; i = prev[i]) cells.push([(i % S) - R, Math.floor(i / S) - R]);
    cells.reverse();
    // drop collinear points
    const out = [cells[0]];
    for (let k = 1; k < cells.length - 1; k++) {
      const a = out[out.length - 1], b = cells[k], c = cells[k + 1];
      if ((b[0] - a[0]) * (c[1] - b[1]) !== (b[1] - a[1]) * (c[0] - b[0])) out.push(b);
    }
    if (cells.length > 1) out.push(cells[cells.length - 1]);
    return out;
  }
  walkable(x, y) { return inside(x, y) && !this.block[idx(x, y)]; }
  randomRoadCell(rnd = Math.random) {
    for (let k = 0; k < 200; k++) {
      const x = Math.round((rnd() * 2 - 1) * 22), y = Math.round((rnd() * 2 - 1) * 22);
      const i = idx(x, y);
      if (!this.block[i] && ['road', 'plaza'].includes(this.kind[i])) return [x, y];
    }
    return [0, 6];
  }
}
