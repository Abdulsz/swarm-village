// The public island is drawn over the town. Nothing in this module publishes
// local agent data, claims a home lot, or pauses a running agent.
import { Container, Graphics, Polygon, Rectangle, Sprite, Text } from '/vendor/pixi.mjs';
import { HEROES, iso, unIso, reducedMotion, R } from './config.js';
import { Actor, plate } from './life.js';
import { idx, inside } from './world.js';
import { glowTexture } from './textures.js';

const SPAWN = [0, 6], DOCK = [16, R];
const GOLD = 0xffd475, AQUA = 0x7af4e2;
const builders = new Map(Object.entries(HEROES).map(([id, hero]) => [hero.guild, id]));
const remove = node => node.destroy({ children: true });

// Plain canvas text only. Keep labels, layout work and texture sizes bounded
// even if a presence packet came from an incompatible client.
function caption(value, max) {
  if (typeof value !== 'string') return '';
  const chars = Array.from(value.slice(0, max * 3).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim());
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
}

function speech(message) {
  const bubble = new Container();
  const text = new Text({ text: message, style: {
    fontFamily: 'Nunito Sans, Segoe UI, sans-serif', fontWeight: '700', fontSize: 15,
    align: 'center', fill: 0x30202b, wordWrap: true, wordWrapWidth: 210, breakWords: true,
  } });
  const w = text.width + 28, h = text.height + 15;
  const bg = new Graphics().roundRect(-w/2, 3-h, w, h, 10).fill({ color: 0x231820, alpha: .48 })
    .poly([-9,-1, 0,10, 9,-1]).fill(0x392735)
    .roundRect(-w/2, -h, w, h, 10).fill(0xfff6df).stroke({ color: 0x392735, width: 2 })
    .poly([-8,-2, 0,7, 8,-2]).fill(0xfff6df);
  text.anchor.set(.5); text.y = -h/2;
  bubble.addChild(bg, text);
  return bubble;
}

// A timber stairway follows the cliff down to a short floating jetty.
function makeHarbor(layer) {
  const port = layer.addChild(new Container());
  const head = iso(DOCK[0], DOCK[1] + .5);
  port.position.set(head.x, head.y);
  port.zIndex = head.y + 120;
  port.hitArea = new Polygon([-30,-41, 40,-8, 40,23, -123,144, -300,152, -300,60, -226,-48, -158,-48, -129,59, -84,52]);
  const pier = port.addChild(new Graphics());
  const ink = 0x3c2530, edge = { color: ink, width: 1.8, join: 'round' };
  const plank = (x, y, drop, color) => {
    pier.poly([x-40,y-8, x+22,y+23, x+22,y+23+drop, x-40,y-8+drop]).fill(0x76412d).stroke(edge)
      .poly([x+22,y+23, x+32,y+18, x+32,y+18+drop, x+22,y+23+drop]).fill(0x4d3026).stroke(edge)
      .poly([x-40,y-8, x-30,y-13, x+32,y+18, x+22,y+23]).fill(color).stroke({color:ink,width:1})
      .moveTo(x-38,y-8).lineTo(x+22,y+22).stroke({color:0xffdf93,width:1.5})
      .circle(x-29,y-8,1.3).circle(x+20,y+17,1.3).fill(0x5a3526);
  };
  const post = (x,y) => {
    pier.roundRect(x-6,y-18,12,40,4).fill(0x72422f).stroke(edge)
      .rect(x-4,y-16,3,33).fill(0xb77a45).ellipse(x,y-18,6,3).fill(0xffcd73).stroke(edge)
      .roundRect(x-7,y-10,14,5,2).fill(0xc5904b).stroke({color:ink,width:1});
  };
  pier.ellipse(-103,105,87,25).fill({color:0x092844,alpha:.48});
  post(-184,94); post(-102,55);
  for (let i=0; i<16; i++) {
    const y = i <= 7 ? i*10 : 70 + (i-7)*5;
    plank(-i*10,y,10,[0xc58550,0xda9c57,0xe6ac61][i%3]);
  }
  post(-125,129); post(-42,87);
  pier.moveTo(-125,119).quadraticCurveTo(-84,128,-42,77).stroke({color:ink,width:5})
    .moveTo(-125,118).quadraticCurveTo(-84,127,-42,76).stroke({color:0xe7af64,width:2.5});

  const light = glowTexture(), lamps = [];
  for (const [x,y] of [[-30,-11],[30,19],[-126,116]]) {
    pier.rect(x-3,y-37,6,39).fill(0x754734).stroke(edge)
      .roundRect(x-7,y-43,14,16,3).fill(0xf39836).stroke(edge)
      .roundRect(x-5,y-42,7,13,2).fill(0xfff9ae)
      .poly([x-10,y-44, x,y-55, x+10,y-44]).fill(0x254256).stroke(edge)
      .circle(x,y-55,2.5).fill(GOLD);
    const lamp = port.addChild(new Sprite(light));
    lamp.anchor.set(.5); lamp.tint = 0xffb334; lamp.blendMode = 'add';
    lamp.position.set(x,y-35); lamps.push(lamp);
  }

  // Separate the sailboat, wash and dock so only the hull rides the waves.
  const wash = port.addChild(new Graphics());
  wash.position.set(-212,130);
  wash.ellipse(0,0,86,19).fill({color:0x123f55,alpha:.7});
  for (const [x,y,w] of [[-94,5,45],[-62,14,27],[-34,16,84],[46,9,38],[68,0,27],[-14,23,44]]) {
    wash.moveTo(x,y).quadraticCurveTo(x+w/2,y+6,x+w,y).stroke({width:3,color:0xcbfff5,cap:'round'});
  }
  const ship = port.addChild(new Graphics());
  ship.x = -212;
  ship.moveTo(-82,-37).quadraticCurveTo(-12,-58,70,-36).lineTo(76,-22)
    .quadraticCurveTo(0,9,-82,-37).fill(0x925134).stroke(edge)
    .ellipse(4,-29,56,8).fill(0x562e2c)
    .roundRect(-10,-149,7,125,3).fill(0x955438).stroke(edge)
    .rect(-9,-143,2,116).fill(0xe5a357)
    .moveTo(-82,-37).lineTo(-7,-127).lineTo(73,-37).stroke({color:ink,width:1.6})
    .poly([-7,-146, 42,-146, 32,-139, 43,-133, -7,-133]).fill(0xe24431).stroke(edge)
    .rect(-6,-145,7,11).fill(0xffc863).circle(-7,-150,4).fill(GOLD).stroke(edge);

  // Stitched ivory jib and a curved mainsail carrying the guild's north star.
  ship.moveTo(-15,-118).quadraticCurveTo(-64,-93,-75,-44)
    .quadraticCurveTo(-48,-53,-15,-45).closePath().fill(0xffefc9).stroke(edge)
    .moveTo(-15,-118).quadraticCurveTo(-50,-84,-55,-52).lineTo(-71,-47)
    .quadraticCurveTo(-62,-90,-15,-118).fill(0x429c9c)
    .moveTo(-14,-114).quadraticCurveTo(-34,-84,-31,-50).lineTo(-15,-46).fill(0xe6bc80)
    .moveTo(0,-127).quadraticCurveTo(64,-98,70,-43)
    .quadraticCurveTo(37,-51,0,-42).closePath().fill(0xffefc9).stroke(edge)
    .moveTo(0,-126).quadraticCurveTo(48,-93,52,-51).lineTo(68,-46)
    .quadraticCurveTo(60,-98,0,-126).fill(0xd89c57)
    .moveTo(1,-126).quadraticCurveTo(55,-94,59,-49)
    .quadraticCurveTo(30,-53,1,-45).fill(0x24747c)
    .moveTo(2,-124).quadraticCurveTo(39,-95,41,-55).lineTo(2,-47).fill(0x329495)
    .circle(25,-76,11).stroke({color:GOLD,width:1.5})
    .poly([25,-97,29,-80,41,-76,29,-72,25,-55,21,-72,9,-76,21,-80]).fill(0xffedaa)
    .circle(25,-76,3).fill(0xe6a246);

  ship.moveTo(-88,-43).quadraticCurveTo(-28,-18,79,-39).lineTo(62,-7)
    .quadraticCurveTo(7,9,-59,-6).closePath().fill(0x85432a).stroke({color:ink,width:3})
    .moveTo(-78,-32).quadraticCurveTo(-9,-12,73,-32).lineTo(67,-21)
    .quadraticCurveTo(-10,-1,-70,-22).fill(0x274252).stroke(edge)
    .moveTo(-87,-42).quadraticCurveTo(-18,-15,78,-38).stroke({color:0xf4bb60,width:4})
    .moveTo(-62,-12).quadraticCurveTo(-6,2,64,-14).stroke({color:0xcd7d3b,width:2})
    .circle(-82,-41,5).fill(GOLD).stroke(edge);
  for (let x=-51; x<=60; x+=22) {
    ship.circle(x,-17-x*x*.002,3).fill(0x171e2c).stroke({color:GOLD,width:1.2});
  }
  return { port, update(t, night) {
    const swell = Math.sin(t*2.15);
    ship.y = 130 + 3*swell;
    ship.rotation = .028*Math.sin(t*1.7);
    wash.scale.x = 1+.07*swell;
    wash.alpha = .72+.22*swell;
    for (const lamp of lamps) lamp.alpha = .18 + night*(.68 + .06*Math.sin(t*5));
  } };
}

// Find a clear place beside the requested cell when several visitors land
// together or a new guild has occupied that part of the map.
function landing(world, x, y, taken) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !inside(x,y)) [x,y] = SPAWN;
  // Prefer lateral separation in screen space before stepping behind someone.
  const free = (a,b) => world.walkable(a,b) && !taken.has(idx(a,b));
  for (let radius = 0; radius <= 5; radius++) {
    if (free(x-radius,y+radius)) return [x-radius,y+radius];
    if (free(x+radius,y-radius)) return [x+radius,y-radius];
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dy = -radius; dy <= radius; dy++) {
        if (Math.max(Math.abs(dx),Math.abs(dy)) !== radius) continue;
        const a = x+dx, b = y+dy;
        if (free(a,b)) return [a,b];
      }
    }
  }
  return SPAWN;
}

class Traveler {
  constructor(ctx, user, local, x, y) {
    this.ctx = ctx;
    this.local = local;
    this.label = ctx.layers.labels.addChild(plate('', local ? GOLD : AQUA));
    this.label.zIndex = local ? 1e6 : 9.9e5;
    this.x = x; this.y = y;
    this.setProfile(user);
    const p = iso(x,y);
    this.actor.at(p.x,p.y);
  }

  setProfile(user) {
    const name = caption(user.name, 20) || 'Traveler';
    if (this.name !== name) {
      this.name = name;
      this.label.set(name);
      this.labelWidth = this.label.width/this.label.scale.x;
    }
    const key = typeof user.avatar === 'string' && Object.hasOwn(HEROES,user.avatar) ? user.avatar : 'captain';
    if (key === this.avatar) return;
    this.avatar = key;
    const { layers, art } = this.ctx;
    const texture = art.heroes[key] || art.heroes.captain;
    if (this.actor) this.actor.setTexture(texture, 68);
    else this.actor = new Actor(layers.world, texture, { height: 68, speed: 195, ring: this.local ? GOLD : AQUA });
  }

  walk(world,x,y) {
    if (this.x === x && this.y === y) return false;
    const { gx, gy } = unIso(this.actor.c.x,this.actor.c.y);
    const path = world.findPath([Math.round(gx),Math.round(gy)], [x,y]);
    if (!path && this.local) return false;
    this.x = x; this.y = y;
    if (reducedMotion || !path || path.length === 1) {
      const p = iso(x,y);
      this.actor.walkTo([]);
      this.actor.at(p.x,p.y);
    } else this.actor.walkTo(path.slice(1).map(([a,b]) => iso(a,b)));
    return true;
  }

  say(message) {
    if (this.bubble) remove(this.bubble);
    this.bubble = this.ctx.layers.labels.addChild(speech(message));
    this.bubble.zIndex = 1.1e6;
    this.bubbleWidth = this.bubble.width;
    this.bubbleHeight = this.bubble.height;
    this.remaining = 7;
  }

  tick(dt,t,scale,placed) {
    this.actor.update(dt,t);
    const {x,y} = this.actor.c;
    this.actor.c.zIndex = y+20; // show the player on the front steps of a building
    if (this.bubble && (this.remaining -= dt) <= 0) {
      remove(this.bubble); this.bubble = null;
    }
    // Move a label a little sideways before stacking it high above a group.
    // Treat speech separately so a wide bubble doesn't push nearby names away.
    const w = this.labelWidth*scale, h = 34*scale;
    const bw = this.bubble ? this.bubbleWidth*scale : 0;
    const bh = this.bubble ? (this.bubbleHeight+9)*scale : 0;
    let best = -Infinity, center = x, bottom;
    for (const shift of [0,22*scale,-22*scale]) {
      let base = y-74;
      for (const box of placed) {
        const distance = Math.abs(box.x-x-shift);
        if (base <= box.top || base-h-bh >= box.bottom) continue;
        if (distance < (box.w+w)/2 && base-h < box.bottom) base = box.top;
        else if (bw && distance < (box.w+bw)/2 && base-h > box.top) base = box.top+h;
      }
      const score = base-Math.abs(shift);
      if (score > best) { best = score; center = x+shift; bottom = base; }
      if (score === y-74) break;
    }
    placed.push({x:center,w,bottom,top:bottom-h});
    this.label.scale.set(scale);
    this.label.position.set(center, bottom-18*scale);
    if (this.bubble) {
      placed.push({x:center,w:bw,bottom:bottom-h,top:bottom-h-bh});
      this.bubble.scale.set(scale);
      this.bubble.position.set(center,bottom-43*scale);
      this.bubble.alpha = reducedMotion ? 1 : Math.min(1,this.remaining*3);
    }
  }

  destroy() {
    this.actor.destroy();
    remove(this.label);
    if (this.bubble) remove(this.bubble);
  }
}

export class Islands {
  constructor({ ctx, app, camera, lookAt, thPlate, thBubble, onHarbor, onMove, onProject }) {
    this.ctx = ctx;
    this.lookAt = lookAt;
    this.onMove = onMove;
    this.onProject = onProject;
    this.travelers = new Map();
    this.projectObjects = [];
    this.workers = [];
    this.homeOnly = [thPlate, thBubble, ctx.layers.fx, ...ctx.world.lots.map(l => l.marker).filter(Boolean)];
    this.paths = ctx.world;
    // The stage is interactive, so even transparent weather sprites can
    // intercept its hit tests and prevent a tap reaching a building or boat.
    for (const key of ['haze','rain','sky','fx']) ctx.layers[key].eventMode = 'none';
    this.harbor = makeHarbor(ctx.layers.world);
    this.interactive(this.harbor.port, () => {
      this.move(...DOCK);
      onHarbor();
    });
    this.destination = ctx.layers.world.addChild(new Graphics());
    this.destination.poly([0,-14,28,0,0,14,-28,0]).fill({color:GOLD,alpha:.3}).stroke({color:GOLD,width:3});
    this.destination.visible = false;
    app.stage.on('pointertap', event => {
      if (event.target !== app.stage || event.button > 0 || ctx.dragged() || !this.self) return;
      const point = camera.toLocal(event.global);
      const { gx,gy } = unIso(point.x,point.y);
      this.move(Math.round(gx), Math.round(gy));
    });
  }

  interactive(node, action) {
    node.eventMode = 'static';
    node.cursor = 'pointer';
    node.on('pointertap', event => {
      if (!this.ctx.dragged() && !(event.button > 0)) action();
    });
  }

  move(x,y) {
    if (!this.self || !this.paths.walkable(x,y) || !this.self.walk(this.paths,x,y)) return;
    const p = iso(x,y);
    this.destination.position.set(p.x,p.y);
    this.destination.zIndex = p.y-1;
    this.onMove(x,y);
  }

  focusHarbor() {
    const {port} = this.harbor;
    this.lookAt(port.x-137,port.y+42,Math.min(1.5,innerWidth/460,innerHeight/420));
  }

  focusSelf() {
    if (!this.self) return;
    const {x,y} = this.self.actor.c;
    this.lookAt(x,y-50,1.1);
  }

  say(userId,text) {
    const message = caption(text,100);
    if (message) this.travelers.get(userId)?.say(message);
  }

  renderHome(show) {
    // Leave .visible and animation state alone. New local agents can appear
    // while visiting, so also apply this after every local scene update.
    const mode = show ? 'static' : 'none';
    this.ctx.world.citadel.sprite.eventMode = mode;
    for (const node of this.homeOnly) node.renderable = show;
    for (const v of this.ctx.views.values()) {
      v.hero.c.eventMode = v.building.eventMode = mode;
      v.hero.c.renderable = v.building.renderable = v.plate.renderable =
        v.flag.renderable = v.bubble.renderable = show;
    }
  }

  project(profile) {
    const { world, layers } = this.ctx;
    const title = caption(profile?.title,32) || caption(profile?.name,20) || 'Guild Hall';
    const guilds = Array.isArray(profile?.buildings) ? profile.buildings.slice(0,16)
      .filter(b => builders.has(b?.guild))
      .map(b => ({ guild:b.guild, progress:Number.isInteger(b.progress) ? Math.min(100,Math.max(0,b.progress)) : 0 })) : [];
    const key = profile ? JSON.stringify([title, guilds]) : '';
    if (key === this.projectKey) return;
    this.projectKey = key;
    for (const node of this.projectObjects) remove(node);
    this.projectObjects = [];
    this.workers = [];
    this.paths = world;
    if (!profile) return;
    const add = (layer,node) => {
      this.projectObjects.push(node);
      return layer.addChild(node);
    };
    const cit = world.citadel.sprite;
    const hit = add(layers.world,new Container());
    hit.hitArea = new Rectangle(cit.x-cit.width/2, cit.y-cit.height, cit.width, cit.height);
    hit.zIndex = cit.zIndex;
    this.interactive(hit,this.onProject);
    const sign = this.sign = add(layers.labels,plate(title));
    sign.position.set(cit.x,cit.y-cit.height-18);
    sign.zIndex = 9e5;
    this.interactive(sign,this.onProject);

    // Reserve the visitor's buildings on a copy of the navigation grid.
    this.paths = Object.create(world);
    this.paths.block = world.block.slice();
    world.lots.forEach(({cx,cy,stand},i) => {
      const project = guilds[i];
      for (let y=cy-1; y<=cy+1; y++) for (let x=cx-1; x<=cx+1; x++) this.paths.block[idx(x,y)] = project ? 1 : 0;
      if (!project) return;
      const { guild, progress } = project;
      const building = world.sprite(guild === 'library' ? 'buildings' : 'guilds',guild);
      if (!building) return;
      const p = iso(cx+1.5,cy+1.5);
      add(layers.world,building);
      building.position.set(p.x,p.y+6);
      building.zIndex = p.y;
      this.interactive(building,this.onProject);
      if (progress === 100) return;
      building.scale.y *= .52+.48*progress/100;
      const bar = add(layers.world,new Graphics());
      bar.position.set(p.x,p.y-5);
      bar.zIndex = p.y+1;
      bar.roundRect(-42,-7,84,14,6).fill(0x251c21).stroke({color:GOLD,width:1.5});
      if (progress) bar.roundRect(-39,-4,78*progress/100,8,4).fill(GOLD);
      const actor = new Actor(layers.world,this.ctx.art.heroes[builders.get(guild)],{height:52});
      const pos = iso(...stand);
      actor.at(pos.x,pos.y+18);
      this.projectObjects.push(actor.c);
      // Workers stand on opposite sides of the lot depending on the road.
      const side = Math.sign(p.x-pos.x);
      actor.facing = -side;
      const hammer = actor.c.addChild(new Graphics());
      hammer.rect(-2,-20,4,24).fill(0xbc7134).stroke({color:0x382629,width:1})
        .roundRect(-8,-24,16,8,2).fill(0x9fb5cb).stroke({color:0x272138,width:1.5})
        .rect(-6,-23,11,2).fill(0xe8f1ff);
      hammer.position.set(side*10,-16);
      const spark = actor.c.addChild(new Graphics());
      spark.star(0,0,5,10,3).fill(0xffcd4e).star(0,0,5,6,2).fill(0xffffcd);
      spark.position.set(side*30,-14);
      this.workers.push({actor,side,hammer,spark});
    });
  }

  sync({self, players = [], visiting = null}) {
    if (typeof visiting?.id !== 'string' || !visiting.id) visiting = null;
    const island = visiting?.id;
    if (island !== this.island || self?.id !== this.selfId) {
      for (const player of this.travelers.values()) player.destroy();
      this.travelers.clear();
      this.island = island;
      this.selfId = self?.id;
      this.renderHome(!visiting);
    }
    this.project(visiting);
    const keep = new Set(), taken = new Set();
    const upsert = (user,local) => {
      if (typeof user?.id !== 'string' || !user.id || keep.has(user.id)) return;
      let player = this.travelers.get(user.id);
      const pos = local ? [player?.x ?? SPAWN[0],player?.y ?? SPAWN[1]] : [user.x,user.y];
      const [x,y] = landing(this.paths,...pos,taken);
      if (!player) {
        player = new Traveler(this.ctx,user,local,x,y);
        this.travelers.set(user.id,player);
      } else {
        player.setProfile(user);
        player.walk(this.paths,x,y);
      }
      taken.add(idx(x,y));
      keep.add(user.id);
      return player;
    };
    this.self = self ? upsert(self,true) : null;
    if (this.self && Array.isArray(players)) {
      for (const player of players.slice(0,100)) upsert(player,false);
    }
    for (const [id,player] of this.travelers) {
      if (keep.has(id)) continue;
      player.destroy();
      this.travelers.delete(id);
    }
  }

  tick(dt,t,zoom,night) {
    if (reducedMotion) t = 0;
    this.harbor.update(t,night);
    const scale = Math.min(2,Math.max(.75,1/zoom));
    if (this.island) {
      this.renderHome(false);
      this.sign.scale.set(Math.min(1.5,scale));
      for (const {actor,side,hammer,spark} of this.workers) {
        const stroke = reducedMotion ? 0 : Math.pow(.5+.5*Math.sin(t*4+actor.phase),3);
        actor.idleLean = side*.13*stroke;
        actor.update(dt,t);
        hammer.rotation = side*(.24+1.45*stroke);
        spark.alpha = Math.max(0,stroke*5-4);
      }
    }
    this.destination.visible = !!this.self?.actor.moving;
    const placed = [];
    for (const player of this.travelers.values()) player.tick(dt,t,scale,placed);
  }
}
