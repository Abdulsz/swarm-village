// Painted, seamless ground textures generated on canvas at startup.
import { Texture } from '/vendor/pixi.mjs';

function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function canvas(size) { const c = document.createElement('canvas'); c.width = c.height = size; return [c, c.getContext('2d')]; }
// draw fn at x,y and its wrapped copies so the texture tiles seamlessly
function wrap(size, x, y, r, fn) {
  for (const dx of [-size, 0, size]) for (const dy of [-size, 0, size]) {
    if (x + dx + r < 0 || x + dx - r > size || y + dy + r < 0 || y + dy - r > size) continue;
    fn(x + dx, y + dy);
  }
}
function blob(ctx, x, y, r, color, alpha) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color.replace('A', alpha)); g.addColorStop(1, color.replace('A', 0));
  ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

export function grassTexture() {
  const S = 256, [c, ctx] = canvas(S), rnd = rng(11);
  ctx.fillStyle = '#6cb447'; ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 40; i++) { const x = rnd() * S, y = rnd() * S, r = 20 + rnd() * 50; const light = rnd() < 0.5; wrap(S, x, y, r, (X, Y) => blob(ctx, X, Y, r, light ? 'rgba(150,210,90,A)' : 'rgba(70,140,50,A)', 0.35)); }
  for (let i = 0; i < 2600; i++) {
    const x = rnd() * S, y = rnd() * S, l = 2 + rnd() * 4, h = 95 + rnd() * 25, li = 34 + rnd() * 22;
    wrap(S, x, y, 6, (X, Y) => { ctx.strokeStyle = `hsla(${h},55%,${li}%,0.55)`; ctx.lineWidth = 1.1; ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X + (rnd() - 0.5) * 2, Y - l); ctx.stroke(); });
  }
  for (let i = 0; i < 26; i++) { const x = rnd() * S, y = rnd() * S; const col = ['#fff6d8', '#ffe066', '#ff9fc0', '#c9a8ff'][Math.floor(rnd() * 4)]; wrap(S, x, y, 3, (X, Y) => { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(X, Y, 1.3, 0, 7); ctx.fill(); }); }
  return Texture.from(c);
}

export function blotchTexture() {
  const S = 256, [c, ctx] = canvas(S), rnd = rng(5);
  ctx.fillStyle = 'rgba(0,0,0,0)'; ctx.clearRect(0, 0, S, S);
  for (let i = 0; i < 18; i++) { const x = rnd() * S, y = rnd() * S, r = 40 + rnd() * 70; const light = rnd() < 0.55; wrap(S, x, y, r, (X, Y) => blob(ctx, X, Y, r, light ? 'rgba(200,235,120,A)' : 'rgba(30,90,40,A)', 0.4)); }
  return Texture.from(c);
}

function stones(S, seed, { base, gap, colors, cell, jitter, round, rows = false }) {
  const [c, ctx] = canvas(S), rnd = rng(seed);
  ctx.fillStyle = gap; ctx.fillRect(0, 0, S, S);
  const n = Math.round(S / cell);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const off = rows && j % 2 ? cell / 2 : 0;
    const x = i * cell + off + (rnd() - 0.5) * jitter, y = j * cell + (rnd() - 0.5) * jitter;
    const w = cell * (0.78 + rnd() * 0.12), h = cell * (0.78 + rnd() * 0.12);
    const col = colors[Math.floor(rnd() * colors.length)];
    wrap(S, x + w / 2, y + h / 2, cell, (X, Y) => {
      const x0 = X - w / 2, y0 = Y - h / 2;
      ctx.fillStyle = col; ctx.beginPath(); ctx.roundRect(x0, y0, w, h, round); ctx.fill();
      const g = ctx.createLinearGradient(x0, y0, x0 + w, y0 + h); g.addColorStop(0, 'rgba(255,255,255,0.22)'); g.addColorStop(0.5, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(0,0,0,0.22)');
      ctx.fillStyle = g; ctx.fill();
    });
  }
  for (let i = 0; i < 300; i++) { const x = rnd() * S, y = rnd() * S; ctx.fillStyle = `rgba(0,0,0,${0.05 + rnd() * 0.08})`; ctx.fillRect(x, y, 1.5, 1.5); }
  if (base) { ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = base; ctx.fillRect(0, 0, S, S); ctx.globalCompositeOperation = 'source-over'; }
  return Texture.from(c);
}
export const cobbleTexture = () => stones(256, 3, { gap: '#6f655a', colors: ['#b9ad9c', '#a89b88', '#c7bba8', '#9d927f', '#b3a28a'], cell: 21, jitter: 5, round: 7 });
export const flagstoneTexture = () => stones(256, 9, { gap: '#8a7a62', colors: ['#e2cfa6', '#d7c294', '#ead9b4', '#cdb88b'], cell: 42, jitter: 2, round: 4, rows: true });

export function dirtTexture() {
  const S = 256, [c, ctx] = canvas(S), rnd = rng(21);
  ctx.fillStyle = '#a07a4c'; ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 30; i++) { const x = rnd() * S, y = rnd() * S, r = 15 + rnd() * 40; wrap(S, x, y, r, (X, Y) => blob(ctx, X, Y, r, rnd() < 0.5 ? 'rgba(190,150,100,A)' : 'rgba(110,80,45,A)', 0.4)); }
  for (let i = 0; i < 500; i++) { const x = rnd() * S, y = rnd() * S, r = 0.8 + rnd() * 2.4; wrap(S, x, y, r, (X, Y) => { ctx.fillStyle = rnd() < 0.5 ? 'rgba(80,58,35,0.5)' : 'rgba(215,185,140,0.6)'; ctx.beginPath(); ctx.arc(X, Y, r, 0, 7); ctx.fill(); }); }
  return Texture.from(c);
}

export function fieldTexture(crop = '#9bcf3f') {
  const S = 128, [c, ctx] = canvas(S), rnd = rng(31);
  ctx.fillStyle = '#7a5530'; ctx.fillRect(0, 0, S, S);
  for (let r = 0; r < 8; r++) {
    const y = r * 16;
    ctx.fillStyle = '#6a4626'; ctx.fillRect(0, y + 10, S, 6);
    for (let x = 0; x < S; x += 4) { ctx.fillStyle = `hsl(${80 + rnd() * 20},${55 + rnd() * 15}%,${36 + rnd() * 14}%)`; ctx.beginPath(); ctx.ellipse(x + 2, y + 5, 2.6, 4.2, 0, 0, 7); ctx.fill(); }
  }
  ctx.globalCompositeOperation = 'overlay'; ctx.fillStyle = crop; ctx.globalAlpha = 0.35; ctx.fillRect(0, 0, S, S);
  return Texture.from(c);
}

export function waterTexture() {
  const S = 256, [c, ctx] = canvas(S), rnd = rng(41);
  ctx.fillStyle = '#2f9fc4'; ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 26; i++) { const x = rnd() * S, y = rnd() * S, r = 30 + rnd() * 60; wrap(S, x, y, r, (X, Y) => blob(ctx, X, Y, r, rnd() < 0.5 ? 'rgba(90,200,230,A)' : 'rgba(20,110,160,A)', 0.4)); }
  ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1.6;
  for (let i = 0; i < 60; i++) { const x = rnd() * S, y = rnd() * S, w = 6 + rnd() * 14; wrap(S, x, y, w, (X, Y) => { ctx.beginPath(); ctx.moveTo(X - w, Y); ctx.quadraticCurveTo(X, Y - 3, X + w, Y); ctx.stroke(); }); }
  return Texture.from(c);
}

export function rockTexture() {
  const S = 256, [c, ctx] = canvas(S), rnd = rng(51);
  const grd = ctx.createLinearGradient(0, 0, 0, S); grd.addColorStop(0, '#8a6a48'); grd.addColorStop(1, '#5c432c');
  ctx.fillStyle = grd; ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 70; i++) {
    const x = rnd() * S, y = rnd() * S, w = 20 + rnd() * 50, h = 10 + rnd() * 22;
    wrap(S, x, y, w, (X, Y) => {
      ctx.fillStyle = `hsl(${25 + rnd() * 10},${18 + rnd() * 14}%,${30 + rnd() * 18}%)`; ctx.beginPath(); ctx.roundRect(X, Y, w, h, 6); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fillRect(X + 3, Y + 2, w - 6, 3);
      ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(X + 2, Y + h - 3, w - 4, 3);
    });
  }
  return Texture.from(c);
}

export function cloudTexture(seed = 1) {
  const S = 256, [c, ctx] = canvas(S), rnd = rng(seed);
  for (let i = 0; i < 14; i++) { const x = 60 + rnd() * 136, y = 100 + rnd() * 60, r = 30 + rnd() * 45; blob(ctx, x, y, r, 'rgba(255,255,255,A)', 0.55); }
  return Texture.from(c);
}

export function glowTexture() {
  const S = 128, [c, ctx] = canvas(S);
  blob(ctx, 64, 64, 64, 'rgba(255,255,255,A)', 1);
  return Texture.from(c);
}
