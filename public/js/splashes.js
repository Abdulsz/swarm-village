import { Container, Graphics, Sprite, Texture } from '/vendor/pixi.mjs';
import { glowTexture } from './textures.js';

// Fountain coordinates are measured on a 300px wide version of the artwork.
// Each lip has its own stream, falling highlights and a small spray at impact.
const spouts = [
  [113,105,115,147,4], [151,110,151,158,5], [186,104,186,149,4],
  [72,141,72,202,5], [96,165,92,234,9], [151,172,151,252,9],
  [207,165,210,234,9], [227,141,228,202,5],
];

export class Fountain {
  constructor(world, sprite) {
    const root = new Container();
    root.eventMode = 'none';
    root.position.set(sprite.x - sprite.width/2, sprite.y - sprite.height);
    root.scale.set(sprite.width / 300);
    root.zIndex = sprite.zIndex + .1;
    world.L.world.addChild(root);
    const streams = new Graphics();
    root.addChild(streams);
    this.drops = spouts.map(([x,y,b,end,w]) => {
      streams.moveTo(x,y).quadraticCurveTo(b,y+10,b,end)
        .stroke({ color: 0x86e8ff, alpha: .7, width: w });
      return Array.from({ length: 12 }, () => {
        const drop = new Sprite(Texture.WHITE);
        drop.anchor.set(.5);
        root.addChild(drop);
        return drop;
      });
    });
    this.jets = root.addChild(new Graphics());
    this.rings = root.addChild(new Graphics());
    this.glints = [[52,208],[174,159],[237,210],[120,49],[106,134],[132,248]].map(([x,y]) => {
      const glint = new Graphics().star(0,0,4,12,3).fill(0xffffff);
      glint.position.set(x,y);
      root.addChild(glint);
      return glint;
    });
  }

  update(t) {
    this.rings.clear();
    const jets = this.jets.clear();
    // Twin arcs from the upper bowl. The tips and droplets follow the same
    // parabola so the flow lands just inside the lower basin.
    for (const side of [-1,1]) {
      const lip = 150 + side*32;
      const rise = 57 + 6*Math.sin(t*2.6 + side);
      const reach = side*(66 + 3*Math.sin(t*2.1));
      jets.moveTo(lip,95).quadraticCurveTo(lip+reach*.5,95-rise,lip+reach,211)
        .stroke({ width: 5, color: 0x5ed6fe, alpha: .8 });
      for (let i = 0; i < 15; i++) {
        const u = (t*1.23 + i/15)%1;
        const x = lip+reach*u;
        const y = 95 - 2*rise*u*(1-u) + 116*u*u;
        jets.circle(x+Math.sin(i*9)*u*3,y,2.6).fill({ color: 0xf0ffff, alpha: .87 });
      }
      const phase = (t*2.3)%1;
      this.rings.ellipse(lip+reach,211,6+phase*10,3+phase*5)
        .stroke({ width: 3, color: 0xe0ffff, alpha: 1-phase });
    }
    spouts.forEach(([x,y,b,end,w],i) => {
      const phase = i*.37 + t*(i<3 ? 2.5 : 1.85);
      const ring = phase % 1;
      this.rings.ellipse(b, end, 5+ring*11, 2+ring*4)
        .stroke({ color: 0xdbffff, width: 2.4, alpha: .95*(1-ring) });
      this.drops[i].forEach((s,j) => {
        const u = (phase + j*.618)%1;
        if (j < 6) {
          const f = .25*u + .75*u*u;
          s.position.set(x+(b-x)*f + Math.sin(2.4*j)*w*.34, y+(end-y)*f);
          s.width = 1.7 + (j%2); s.height = 4 + f*14;
          s.alpha = Math.sin(Math.PI*u)*.95;
        } else {
          s.position.set(b + (j%2 ? -1 : 1)*u*(j+3), end - u*(1-u)*(j*4));
          s.width = s.height = 3;
          s.alpha = 1-u*u;
        }
      });
    });
    this.glints.forEach((s,i) => {
      const pulse = Math.max(0, Math.sin(t*3 + i*2.4)) ** 6;
      s.scale.set(.3 + pulse); s.alpha = .3 + .7*pulse;
    });
  }
}

// Each pod has a stretch of open sea, with enough clearance for both splashes.
// [centre x, waterline, half jump length, period, delay, companion]
const routes = [
  [-938, 653, 116, 7.4, .6, true], [827, 700, 108, 9, 3.4, true],
  [-263, 976, 108, 6.9, .47, true], [345, 982, 112, 8.2, 4.5, false],
  [6, 1050, 115, 7.1, 2.4, false],
];

function splash(g, x, y, age, size) {
  if (age <= 0 || age >= 1.35) return;
  const a = 1-age/1.35;
  for (const offset of [0, .18]) {
    if (age < offset) continue;
    const r = size * (8 + (age-offset)*49);
    g.ellipse(x,y,r,r*.32).stroke({ width: 2*a+.6, color: 0xdeffff, alpha: a });
  }
  for (let j = 0; j < 18; j++) {
    const u = age / (.38 + j%5*.095);
    if (u > 1) continue;
    const dx = Math.sin(j*17) * (8 + u*37);
    const h = 10 + j%7*6;
    g.ellipse(x + dx*size, y + size*(Math.cos(j)*6 - 4*h*u*(1-u)), size*1.8, size*(2+3*Math.abs(u-.5)))
      .fill({ color: 0xf4ffff, alpha: 1-u*u });
  }
}

class Dolphin {
  constructor(layer, art, shadow, route, calf) {
    this.route = route;
    this.calf = calf;
    this.root = layer.addChild(new Container());
    this.root.eventMode = 'none';
    this.shadow = this.root.addChild(new Sprite(shadow));
    this.shadow.anchor.set(.5); this.shadow.tint = 0x013456;
    this.swimmer = this.root.addChild(new Sprite(art.dolphin_rise));
    this.swimmer.anchor.set(.5); this.swimmer.tint = 0x448899;
    this.body = this.root.addChild(new Sprite(art.dolphin));
    this.poses = [art.dolphin_rise, art.dolphin, art.dolphin_dive];
    this.body.mask = this.root.addChild(new Graphics().rect(-220,-240,440,240).fill(0xffffff));
    this.spray = this.root.addChild(new Graphics());
  }

  update(t) {
    const [x,y,span,period,delay] = this.route;
    const elapsed = t - delay - (this.calf ? .5 : 0);
    const age = elapsed % period;
    this.root.visible = age >= 0 && age < 3.45;
    if (!this.root.visible) return;
    const dir = Math.floor(elapsed/period)%2 ? -1 : 1;
    const size = this.calf ? .73 : 1;
    this.root.position.set(x - (this.calf ? dir*54 : 0), y + (this.calf ? 48 : 0));
    this.root.scale.set(dir*size,size);
    const u = (age - .52) / 1.44;
    const dx = (2*u-1)*span;
    const height = 4*88*u*(1-u);
    const angle = Math.atan2(4*88*(2*u-1), 2*span);
    const underwater = Math.min(1,Math.max(0, -height/70));
    this.shadow.position.set(dx,4);
    this.shadow.width = 115 - Math.max(0,height)*.24; this.shadow.height = 29;
    this.shadow.alpha = .6 * (1-underwater);
    this.swimmer.position.set(dx,5);
    this.swimmer.scale.set(94/this.swimmer.texture.width);
    this.swimmer.alpha = .55*underwater * Math.max(0,1 - Math.abs(2*u-1)*.6);
    // Register the three poses at the shoulder. Account for the pitch already
    // painted into the diving sprite when rotating to the tangent of the arc.
    const pose = u < .28 ? 0 : u < .69 ? 1 : 2;
    const body = this.body;
    body.visible = height > -62;
    body.texture = this.poses[pose];
    body.anchor.set(.56, pose === 1 ? .33 : .54);
    body.scale.set((pose === 1 ? 88 : 101) / body.texture.width);
    body.position.set(dx,-height);
    body.rotation = angle - (pose === 2 ? .53 : 0);
    this.spray.clear();
    splash(this.spray, -span, 0, age-.39, .84);
    splash(this.spray, span, 0, age-1.82, 1.1);
  }
}

export class Dolphins {
  constructor(world) {
    const shadow = glowTexture();
    this.pod = routes.flatMap(route => (route[5] ? [false,true] : [false])
      .map(calf => new Dolphin(world.L.sea, world.art.animals, shadow, route, calf)));
  }

  update(t) {
    for (const dolphin of this.pod) dolphin.update(t);
  }
}
