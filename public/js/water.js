// World-space water. The ocean, lake and waterfall share one small noise texture.
// Positions stay locked to the coast when the camera moves or changes scale.
import { Graphics, Mesh, MeshGeometry, Shader, Sprite, Texture } from '/vendor/pixi.mjs';
import { iso, R, TW, TH } from './config.js';
import { CLIFF_HEIGHT } from './world.js';
import { noiseTexture, glowTexture } from './textures.js';

const vertex = `
  attribute vec2 aPosition;
  uniform mat3 uProjectionMatrix, uWorldTransformMatrix, uTransformMatrix;
  varying vec2 p;
  void main() {
    p = aPosition;
    gl_Position = vec4((uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix * vec3(p, 1.)).xy, 0., 1.);
  }
`;

const common = `
  precision highp float;
  varying vec2 p;
  uniform sampler2D uNoise;
  uniform float uTime, uNight, uRain;
  uniform vec2 uIsland;
  uniform float uDrop;
  uniform vec3 uLake;
  uniform vec2 uChannel;
  // Smooth the interpolation within a noise cell without losing the repeating border.
  vec3 noiseAt(vec2 q) {
    vec2 f = fract(q);
    return texture2D(uNoise, (floor(q) + f*f*(3. - 2.*f) + .5) / 256.).rgb;
  }
  vec3 froth() { return mix(vec3(.94,1.,1.), vec3(.66,.92,1.), uNight); }
  vec4 waterColor(vec3 c) { return vec4(c * mix(vec3(1.), vec3(.66,.77,.86), uRain), 1.); }
`;

const surface = `
  uniform float uPond;
  void main() {
    float shore, stream = 0.;
    vec2 at = p;
    if (uPond > .5) {
      // Projected radius and banks of the small outflow in isometric coordinates.
      vec2 d = p - uLake.xy;
      float along = d.y + .5*d.x;
      float across = d.y - .5*d.x;
      if (p.y + .5*p.x > uIsland.y + 1.) discard;
      float bank = max(abs(across - uChannel.x) - uChannel.y, 48. - along);
      shore = max(uLake.z - length(d * vec2(1.,2.)), -bank);
      if (shore < -13.) discard;
      stream = smoothstep(78., 164., along) * (1. - smoothstep(0., 12., bank));
    } else {
      float side = abs(p.x);
      shore = max(side - uIsland.x, .5 * side + max(p.y - uDrop, -p.y) - uIsland.y);
      if (shore < -4.) discard;
    }

    // Broad swells bend the two faster, opposing sets of ripples.
    float t = uTime * (1. + uPond*.2);
    // Carry fine waves along with the swell, including offshore.
    vec2 drift = vec2(24., 8.) * t;
    vec3 swell = noiseAt((at-drift*.78) / vec2(138., 79.));
    vec2 uv = at + (swell.rg - .5) * vec2(32.,21.);
    vec3 wave = noiseAt((uv-drift*1.24) / vec2(39., 13.));
    vec3 chop = noiseAt((at - drift + 5.*wave.rg) / vec2(16.,4.7) + vec2(.37,-.54)*t);
    vec3 fleck = noiseAt((at-drift) / vec2(6.,2.) - vec2(.94,1.1)*t);
    float ripple = wave.r*.48 + chop.r*.36 + fleck.r*.16;
    float depth = smoothstep(0., mix(290., 194., uPond), shore + (swell.b - .5)*60.);
    vec3 deep = mix(vec3(.035,.39,.59), vec3(.05,.17,.36), uNight);
    vec3 shallows = mix(vec3(.105,.76,.76), vec3(.08,.49,.66), uNight);
    vec3 color = mix(shallows, deep, depth);
    color += vec3(.075,.14,.14) * ((swell.g-.5) + (ripple-.5)*1.2);
    color += vec3(.11,.18,.17) * smoothstep(.63,.8,ripple) * (.46 + wave.g);
    // Broken highlights follow the crests instead of sliding with a whole texture.
    float glint = smoothstep(.8,.92,ripple + .08*chop.g) * (.22 + .76*swell.r);
    color = mix(color, froth(), glint);

    // Advancing sheets of foam leave separate, fading lines of wash behind them.
    float edge = shore + (wave.b-.5)*9. + (chop.b-.5)*4.;
    float tide = (6. + 4.*sin(t*1.64 + swell.r*4.)) * (1. - uPond*.72);
    float swash = 1. - smoothstep(tide, tide+5., edge);
    float line = abs(edge - tide - 7. - swell.r*9.);
    float wash = (swash*(.45 + .55*fleck.g) + (1. - smoothstep(.5, 3., line)) * wave.b*.65);
    color = mix(color, froth(), clamp(wash * (1. - .62*uPond), 0., 1.));
    if (uPond > .5) {
      if (shore < 0.) {
        vec3 sand = vec3(.83,.69,.42) * mix(vec3(1.),vec3(.48,.61,.84),uNight);
        color = sand * (.88 + .14*fleck.b + .1*wave.g);
      }
      vec2 flow = vec2(p.y - p.x*.5, p.y + p.x*.5);
      float current = noiseAt(flow / vec2(4.,23.) - vec2(0., 4.8*t)).r;
      color = mix(color, froth(), stream * (.12 + .58*smoothstep(.52,.96,current)));
    }
    gl_FragColor = waterColor(color);
  }
`;

const cascade = `
  void main() {
    // A sheet peeling away from the cliff with a constant downward acceleration.
    float height = p.y + .5*p.x - uIsland.y;
    float h = clamp(height / uDrop, 0., 1.);
    float fallTime = sqrt(h + .025);
    float width = uChannel.y + 6.*h*h;
    float x = p.x - (uIsland.y - uLake.y - uChannel.x) - 19.*(fallTime - .16);
    vec3 ribbon = noiseAt(vec2(x*.105, 4.*fallTime - 3.6*uTime));
    vec3 thread = noiseAt(vec2(x*.36, 7.*fallTime - 6.3*uTime));
    if (height < -3. || height > uDrop + 7.*thread.g || abs(x) > width + 4.*ribbon.r) discard;
    vec3 c = mix(vec3(.07,.59,.78), vec3(.11,.44,.71), uNight);
    float edge = smoothstep(width-6., width+2., abs(x));
    float foam = .13 + .38*ribbon.b + .42*smoothstep(.45,.95,thread.r) + .4*edge;
    foam += .35*(1. - smoothstep(.0,.19,h)) + .4*smoothstep(.72,1.,h);
    gl_FragColor = waterColor(mix(c, froth(), min(1.,foam)));
  }
`;

function waterMesh(parent, uniforms, fragment, x0, y0, x1, y1) {
  const geometry = new MeshGeometry({ positions: new Float32Array([x0,y0, x1,y0, x1,y1, x0,y1]) });
  const shader = Shader.from({ gl: { vertex, fragment: common + fragment }, resources: uniforms });
  const mesh = new Mesh({ geometry, shader });
  mesh.eventMode = 'none';
  parent.addChild(mesh);
  return shader.resources.water.uniforms;
}

export class Water {
  constructor(world) {
    const { L, lake, art } = world;
    const corner = iso(R + .5, R + .5);
    const center = iso(lake.cx, lake.cy);
    const radius = lake.r * Math.SQRT2 * TW / 2;
    const bank = (22 - lake.cy) * TH, halfWidth = 37;
    const lip = corner.y - center.y - bank;
    const noise = noiseTexture();
    const materials = (pond) => ({
      uNoise: noise.source,
      water: {
        uTime: { value: 0, type: 'f32' }, uRain: { value: 0, type: 'f32' },
        uNight: { value: 0, type: 'f32' }, uPond: { value: pond, type: 'f32' },
        uIsland: { value: [corner.y * TW / TH, corner.y], type: 'vec2<f32>' },
        uDrop: { value: CLIFF_HEIGHT, type: 'f32' },
        uLake: { value: [center.x, center.y, radius], type: 'vec3<f32>' },
        uChannel: { value: [bank, halfWidth], type: 'vec2<f32>' },
      },
    });
    this.materials = [
      waterMesh(L.sea, materials(0), surface, -24000, -16000, 24000, 16000),
      waterMesh(L.water, materials(1), surface, -radius-16, center.y-radius/2-12, lip+halfWidth+18, corner.y),
      waterMesh(L.water, materials(1), cascade, lip-55, center.y, lip+80, corner.y+CLIFF_HEIGHT),
    ];

    const rocks = (x, y, w, texture = art.nature.rocks) => {
      const s = new Sprite(texture);
      s.anchor.set(.5, 1); s.position.set(x, y); s.scale.set(w / texture.width);
      L.water.addChild(s);
    };
    for (let i = 0; i < 28; i++) {
      const a = i*2*Math.PI/28, x = Math.cos(a)*radius;
      const y = Math.sin(a)*radius/2;
      if (x > 0 && Math.abs(y - .5*x - bank) < halfWidth+8) continue;
      if (i%5 < 3) rocks(x, center.y + y + 6, 10 + i*13%22);
    }
    for (const side of [-1,1]) {
      const x = lip + side * (halfWidth + 11);
      rocks(x, corner.y - x/2 + 10, 39);
      rocks(x + 22, corner.y - x/2 + CLIFF_HEIGHT + 10, 46);
      for (let i = 0; i < 16; i++) {
        const u = 256 + 86*i + Math.sin(i*12.3)*37 + side*19;
        const w = 24 + (i*31)%43;
        rocks(side*u, corner.y - u/2 + CLIFF_HEIGHT + w*.4, w, i%3 ? art.nature.rocks : art.nature.boulder);
      }
    }
    this.trails = L.water.addChild(new Graphics());
    this.center = center;
    this.lip = lip;
    this.brinkY = corner.y - lip/2;
    this.pool = { x: lip + 18, y: corner.y - lip/2 + CLIFF_HEIGHT + 2 };
    this.spray = [];
    const mist = glowTexture();
    for (let i = 0; i < 86; i++) {
      const s = new Sprite(i < 35 ? mist : Texture.WHITE);
      s.anchor.set(.5);
      L.water.addChild(s);
      this.spray.push(s);
    }
  }

  // Follow the narrowing channel in isometric space. Each fleck speeds up at
  // the brink, then accelerates down the face and fans out in the plunge pool.
  trace(age, lane) {
    if (age < 1) {
      const u = .55*age + .45*age*age;
      const bend = Math.sin(Math.PI*u);
      const x = -116 + (this.lip+116)*u + Math.sin(5*u)*bend*13;
      const y = this.center.y - 14 + (this.brinkY-this.center.y+14)*u - 24*bend;
      return [x-lane*29, y + lane*(14.5+15*bend)];
    }
    const fall = Math.min(1,(age-1)*6);
    const out = Math.max(0,age-1-1/6);
    const offset = lane*(29 + out*130);
    return [this.lip + 18*fall - offset + out*210,
      this.brinkY + offset*.5 + fall*fall*CLIFF_HEIGHT + out*144];
  }

  update(t, night, rain) {
    for (const u of this.materials) {
      u.uTime = t; u.uNight = night; u.uRain = rain;
    }
    const g = this.trails.clear();
    for (let i = 0; i < 74; i++) {
      const age = (t*(.255 + i%4*.018) + i*.618) % 1.65;
      const lane = Math.sin(i*54.7);
      const [x0,y0] = this.trace(Math.max(0,age-.016-(i%5)*.007), lane);
      const [x1,y1] = this.trace(age, lane);
      const fade = Math.min(1, age*7, (1.65-age)*2.3);
      g.moveTo(x0,y0).lineTo(x1,y1).stroke({ width: 1+i%3*.65, cap: 'round',
        color: 0xd6ffff, alpha: fade*(.44+.26*Math.sin(i))*(1-night*.34) });
    }
    const { x, y } = this.pool;
    for (let i = 0; i < this.spray.length; i++) {
      const s = this.spray[i], a = (t*(1.2 + (i%7)*.09) + i*.618) % 1;
      const dx = ((i*.618)%1 - .5)*94;
      const h = i < 35 ? 10 : 12 + i%19;
      const w = i < 35 ? 34 + a*25 : 2 + i%3;
      s.position.set(x + dx + a*(10 + dx*.25), y - dx*.5 + a*14 - 4*h*a*(1-a));
      s.width = w; s.height = i < 35 ? w*.75 : w;
      s.alpha = (1-a*a) * (1 - night*.3);
      s.tint = 0xd9fcff;
    }
  }
}
