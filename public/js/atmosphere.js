import { Container, Graphics, Sprite, Texture } from '/vendor/pixi.mjs';
import { iso } from './config.js';
import { glowTexture } from './textures.js';

// Window centres and apertures in the original paintings, normalized to a
// common width for each sprite. A halo lights the masonry around each pane.
const windows = {
  citadel: [600,
    [260,192,9,24],[381,191,9,23],[226,268,8,26],[259,282,8,29],[294,299,8,29],
    [349,298,8,29],[382,281,8,28],[414,263,8,25],[248,398,15,35],[295,411,6,22],
    [39,349,6,15],[74,350,7,15],[109,339,6,14],[33,519,7,18],
    [329,461,7,15],[365,471,8,16],[400,464,6,16],[325,648,7,16],[406,645,6,16],
    [502,362,6,14],[536,370,8,14],[570,361,6,14],[571,537,6,14]],
  library: [300,[69,251,10,66],[119,270,10,63],[188,271,10,64],[236,251,10,67],
    [150,147,8,16],[108,139,5,15],[192,138,5,15]],
  cottage: [300,[95,159,20,13],[55,200,17,19],[134,235,19,19]],
  townhouse: [300,[86,234,13,22],[215,232,13,18],[214,156,16,18],[183,328,12,17],[224,305,12,18]],
  tavern: [300,[66,188,12,19],[108,208,13,18],[197,203,12,18],[242,190,12,18],[124,266,13,14]],
  temple: [300,[18,226,10,12],[124,275,12,13],[102,176,17,48]],
  watchtower: [300,[79,445,15,36]],
  windmill: [300,[235,245,16,19],[131,251,14,19]],
};

const daylight = [255,255,255];
const mixTint = (night, rain, moon, day = daylight) => {
  const channel = (i, shade) => Math.round((day[i] + night*(moon[i]-day[i]))*(1-rain*shade));
  return (channel(0,.34) << 16) | (channel(1,.24) << 8) | channel(2,.13);
};

export class Lighting {
  constructor(world) {
    const { L } = world;
    this.layers = L;
    this.glow = glowTexture();
    this.scenery = L.world.children.slice();
    this.sources = [];
    this.flames = [];
    L.lights.eventMode = 'none';
    this.haze = L.haze.addChild(new Sprite(Texture.WHITE));
    this.haze.position.set(-12000,-8000);
    this.haze.width = 24000; this.haze.height = 16000;
    for (const {name, sprite} of world.buildings) {
      const { x, y, width, height } = sprite;
      if (!windows[name] && name !== 'fountain') continue;
      const light = this.source(sprite.zIndex);
      if (name === 'fountain') {
        this.halo(light, x, y-height*.39, width*1.3, width*.9, 0x47ddff, .56);
        continue;
      }
      const [reference, ...panes] = windows[name];
      const scale = width / reference;
      for (const [px,py,w,h] of panes) {
        const cx = x + (px-reference/2)*scale, cy = y-height+py*scale;
        const radius = Math.max(25, h*scale*3.5);
        this.halo(light,cx,cy,radius,radius,0xff972c,.45);
        this.halo(light,cx,cy,w*scale*3,h*scale*1.8,0xffc146,.79);
        const core = new Graphics().roundRect(-w/2,-h/2,w,h,Math.min(3,w/2)).fill(0xffe8a1);
        core.position.set(cx,cy); core.scale.set(scale);
        light.addChild(core);
      }
      this.halo(light,x,y-height*.12,width*1.2,width*.42,0xff922b,.19);
    }

    // Warm pools at the town gates, road junctions and the path down to the lake.
    for (const [gx,gy] of [[5,2],[2,5],[-5,2],[2,-5],[9,9],[-9,9],[9,-9],[-9,-9],
      [17,9],[9,17],[17,-9],[-9,17],[-17,9],[9,-17],[17,17],[20,17],[17,20],
      [0,25],[7,25],[12,25],[25,0],[25,7],[25,13],[25,18],[17,24]]) {
      const {x,y} = iso(gx,gy);
      const lamp = new Graphics();
      lamp.ellipse(3,0,11,3.5).fill({color:0x29212c,alpha:.28})
        .roundRect(-6,-5,12,6,2).fill(0x352934).ellipse(0,-5,6,2).fill(0x976437)
        .rect(-2.6,-28,5.2,24).fill(0x322433).rect(-1.9,-26,1.5,21).fill(0x9b673e)
        .roundRect(-4,-10,8,2,1).fill(0xe3b355).roundRect(-4,-25,8,2,1).fill(0xd49743)
        .poly([-7,-38,7,-38,5,-26,-5,-26]).fill(0x3c2930)
        .poly([-5,-37,1,-37,1,-28,-3.5,-28]).fill(0xffedaa)
        .poly([2,-37,5,-37,3.5,-28,2,-28]).fill(0xf6ad47)
        .poly([-9,-38,0,-47,9,-38]).fill(0x29304c)
        .poly([-8,-39,0,-47,2,-39]).fill(0x596388)
        .roundRect(-9,-39,18,1.6,.8).fill(0xc18b48).circle(0,-47,1.8).fill(0xf6bd61);
      lamp.position.set(x,y); lamp.zIndex = y;
      L.world.addChild(lamp);
      const light = this.source(y);
      this.halo(light,x,y,175,84,0xffad49,.48);
      this.flames.push(this.halo(light,x,y-32,76,76,0xff9b32,.63));
      this.halo(light,x,y-32,18,23,0xffeea0,1);
    }
    this.fireflies = [];
    for (let i = 0; i < 86; i++) {
      const x = Math.sin(i*231)*1120, y = Math.sin(i*73)*(730-Math.abs(x)*.5);
      if (Math.abs(x)<210 && Math.abs(y)<326) continue;
      const glow = this.halo(L.lights,x,y,16,16,0xffdf52,.5);
      const core = this.halo(L.lights,x,y,6,6,0xfffdbe,1);
      this.fireflies.push({glow,core,x,y});
    }
  }

  // A lamp should disappear behind a tree just like the post supporting it.
  source(z) {
    const group = this.layers.world.addChild(new Container());
    group.zIndex = z + .05;
    group.eventMode = 'none';
    this.sources.push(group);
    return group;
  }

  halo(group,x,y,w,h,tint,alpha) {
    const s = group.addChild(new Sprite(this.glow));
    s.anchor.set(.5); s.position.set(x,y);
    s.width = w; s.height = h;
    s.blendMode = 'add'; s.tint = tint; s.alpha = alpha;
    return s;
  }

  update(t, night, rain) {
    const L = this.layers;
    // Lift the shadow floor with cool moonlight. Scenery inherits the world's
    // rain tint as well as its own, so soften that second pass after dark.
    const ground = mixTint(night, rain, [89,119,193]);
    L.terrain.tint = L.groundTop.tint = L.cliffs.tint = ground;
    // Keep people and active guilds legible in the moonlight.
    L.world.tint = mixTint(night, rain * (1 - .55*night), [244,239,255]);
    const tint = mixTint(night, rain, [132,162,227]);
    if (this.lastTint !== tint) {
      this.lastTint = tint;
      for (const item of this.scenery) if (!item.destroyed) item.tint = tint;
    }
    L.water.tint = mixTint(night, rain, [153,193,236]);
    L.sky.tint = mixTint(night, rain, [127,153,208]);
    this.haze.tint = mixTint(night, 0, [65,87,149], [36,52,101]);
    L.haze.alpha = night*.15 + rain*.07;
    L.lights.alpha = night + (1-night)*rain*.55;
    L.lights.visible = L.lights.alpha > 0;
    for (const group of this.sources) {
      group.visible = L.lights.visible;
      group.alpha = L.lights.alpha;
    }
    if (!L.lights.visible) return;
    this.flames.forEach((s,i) => { s.alpha = .67 + .07*Math.sin(i*13+t*3) + .04*Math.cos(t*7+i); });
    this.fireflies.forEach(({glow,core,x,y},i) => {
      const k = night * (1-rain) * Math.max(0,Math.sin(t*1.5 + i*13));
      glow.alpha = k*.54; core.alpha = k;
      glow.position.set(x+Math.cos(t*.7+i)*26,y+Math.sin(t*.93+i)*16);
      core.position.copyFrom(glow.position);
    });
  }
}

function rainTextures() {
  const streak = document.createElement('canvas');
  streak.width = 4; streak.height = 36;
  const ctx = streak.getContext('2d');
  const gradient = ctx.createLinearGradient(0,0,0,36);
  gradient.addColorStop(0,'transparent');
  gradient.addColorStop(1,'white');
  ctx.fillStyle = gradient; ctx.fillRect(0,0,4,36);
  const ring = document.createElement('canvas');
  ring.width = 48; ring.height = 20;
  const rc = ring.getContext('2d');
  rc.strokeStyle = 'white'; rc.lineWidth = 2.5;
  rc.beginPath(); rc.ellipse(24,10,22,8,0,0,Math.PI*2); rc.stroke();
  return { streak: Texture.from(streak), ring: Texture.from(ring) };
}

// Simulate in the viewport so zooming out never multiplies the particle count.
export class Rain {
  constructor(layers, camera) {
    this.streaks = layers.rain;
    this.rings = layers.ripples;
    this.camera = camera;
    this.streaks.eventMode = this.rings.eventMode = 'none';
    this.drops = [];
    this.textures = rainTextures();
  }

  update(t, amount, reduced) {
    const { streaks, rings, camera, drops } = this;
    streaks.visible = rings.visible = amount > 0;
    if (!streaks.visible) return;
    const zoom = camera.scale.x;
    // Ground-level impacts pass behind buildings, falling drops in front.
    for (const layer of [streaks, rings]) {
      layer.position.set(-camera.x/zoom, -camera.y/zoom);
      layer.scale.set(1/zoom);
      layer.alpha = amount * (reduced ? .48 : 1);
    }
    const w = innerWidth, h = innerHeight;
    const n = Math.min(1250,Math.ceil(w*h/1600));
    while (drops.length < n) {
      const ring = drops.length%6 === 0;
      const s = new Sprite(ring ? this.textures.ring : this.textures.streak);
      s.anchor.set(.5);
      s.tint = 0xd3edff;
      (ring ? rings : streaks).addChild(s);
      drops.push({s, ring, x:Math.random(), y:Math.random(), depth:.48 + Math.random()*.6});
    }
    for (let i=0; i<drops.length; i++) {
      const {s,ring,x,y,depth} = drops[i];
      s.visible = i < n;
      if (!s.visible) continue;
      if (ring) {
        const phase = t*2.3+y;
        const u = phase%1, cycle = Math.floor(phase);
        s.position.set(((x+.618*cycle)%1)*w, ((y+.417*cycle)%1)*h);
        s.width = (5+19*u)*depth; s.height = s.width*.42;
        s.alpha = (1-u)*.54;
      } else {
        const d = t*depth;
        s.position.set(((x*w - d*176) % w + w) % w, (y*h + d*812)%(h+42)-21);
        s.rotation = .213;
        s.width = depth*1.65; s.height = depth*29;
        s.alpha = .72*depth;
      }
    }
  }
}
