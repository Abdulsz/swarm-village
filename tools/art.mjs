// Art pipeline: generate sheets with fal.ai, remove backgrounds, split grids, trim, export webp + manifest.
// usage:
//   node tools/art.mjs gen <sheetId...> [--v=N]     generate raw sheet(s) -> art/raw/<id>.png (keeps older as <id>.vN.png)
//   node tools/art.mjs cut <sheetId...>             bg-remove + split + trim -> public/assets/<group>/<name>.webp
//   node tools/art.mjs texture <name> "<prompt>"    seamless top-down texture -> public/assets/textures/<name>.webp
//   node tools/art.mjs manifest                     rebuild public/assets/manifest.json
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { fal } from '@fal-ai/client';
import { SHEETS, buildPrompt } from './art-spec.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(ROOT, 'art', 'raw');
const CUT = path.join(ROOT, 'art', 'cut');
const ASSETS = path.join(ROOT, 'public', 'assets');
for (const d of [RAW, CUT, ASSETS]) fs.mkdirSync(d, { recursive: true });

function falKey() {
  if (process.env.FAL_KEY) return process.env.FAL_KEY;
  try { return execFileSync('powershell', ['-NoProfile', '-Command', '[Environment]::GetEnvironmentVariable("FAL_KEY","User")'], { encoding: 'utf8' }).trim(); } catch { return ''; }
}
fal.config({ credentials: falKey() });

const MODEL = process.env.ART_MODEL || 'fal-ai/nano-banana-pro';
const byId = Object.fromEntries(SHEETS.map((s) => [s.id, s]));

async function upload(file) {
  const buf = fs.readFileSync(file);
  return fal.storage.upload(new Blob([buf], { type: 'image/png' }));
}
async function download(url, file) {
  const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
  fs.writeFileSync(file, buf);
  return file;
}

async function gen(id) {
  const sheet = byId[id];
  if (!sheet) throw new Error('unknown sheet ' + id);
  const prompt = buildPrompt(sheet);
  const refs = (sheet.ref || []).map((r) => path.join(RAW, r + '.png')).filter((f) => fs.existsSync(f));
  const input = { prompt, num_images: 1, aspect_ratio: sheet.aspect || '1:1', output_format: 'png', resolution: sheet.grid[0] * sheet.grid[1] > 1 ? '2K' : '2K' };
  let model = MODEL;
  if (refs.length) { model = MODEL + '/edit'; input.image_urls = await Promise.all(refs.map(upload)); }
  const t0 = Date.now();
  const res = await fal.subscribe(model, { input, logs: false });
  const url = res.data?.images?.[0]?.url;
  if (!url) throw new Error('no image: ' + JSON.stringify(res.data).slice(0, 300));
  const out = path.join(RAW, id + '.png');
  if (fs.existsSync(out)) { let n = 1; while (fs.existsSync(path.join(RAW, `${id}.v${n}.png`))) n++; fs.renameSync(out, path.join(RAW, `${id}.v${n}.png`)); }
  await download(url, out);
  console.log(`gen ${id} (${model}, refs: ${refs.length}) ${((Date.now() - t0) / 1000).toFixed(0)}s -> art/raw/${id}.png`);
}

async function removeBg(file, out) {
  const url = await upload(file);
  const res = await fal.subscribe('fal-ai/birefnet/v2', { input: { image_url: url, model: 'General Use (Heavy)', operating_resolution: '2048x2048', output_format: 'png', refine_foreground: true } });
  const u = res.data?.image?.url;
  if (!u) throw new Error('bg removal failed: ' + JSON.stringify(res.data).slice(0, 200));
  return download(u, out);
}

// Local background removal for flat-grey-background sheets.
async function removeBgLocal(file, out) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, N = W * H;
  // background color: median-ish average of the outer border
  let r = 0, g = 0, b = 0, n = 0;
  for (let x = 0; x < W; x += 4) for (const y of [2, H - 3]) { const i = (y * W + x) * 3; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
  for (let y = 0; y < H; y += 4) for (const x of [2, W - 3]) { const i = (y * W + x) * 3; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
  const bg = [r / n, g / n, b / n];
  const dist = new Float32Array(N);
  for (let p = 0; p < N; p++) {
    const i = p * 3; const dr = data[i] - bg[0], dg = data[i + 1] - bg[1], db = data[i + 2] - bg[2];
    // grey-ness matters: background is neutral; penalise saturated pixels
    const mx = Math.max(data[i], data[i + 1], data[i + 2]), mn = Math.min(data[i], data[i + 1], data[i + 2]);
    dist[p] = Math.sqrt(dr * dr + dg * dg + db * db) + (mx - mn) * 1.5;
  }
  const T = 34;
  const isBg = new Uint8Array(N);
  const label = new Int32Array(N).fill(-1);
  let comp = 0;
  for (let s = 0; s < N; s++) {
    if (label[s] !== -1 || dist[s] >= T) continue;
    const stack = [s]; label[s] = comp; const members = []; let touches = false;
    while (stack.length) {
      const p = stack.pop(); members.push(p);
      const x = p % W, y = (p / W) | 0;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) touches = true;
      if (x > 0) { const q = p - 1; if (label[q] === -1 && dist[q] < T) { label[q] = comp; stack.push(q); } }
      if (x < W - 1) { const q = p + 1; if (label[q] === -1 && dist[q] < T) { label[q] = comp; stack.push(q); } }
      if (y > 0) { const q = p - W; if (label[q] === -1 && dist[q] < T) { label[q] = comp; stack.push(q); } }
      if (y < H - 1) { const q = p + W; if (label[q] === -1 && dist[q] < T) { label[q] = comp; stack.push(q); } }
    }
    // enclosed pockets: remove only if fairly large and very close to the bg color
    let keep = touches;
    if (!touches && members.length > 250) { let avg = 0; for (const p of members) avg += dist[p]; keep = avg / members.length < 16; }
    if (keep) for (const p of members) isBg[p] = 1;
    comp++;
  }
  // alpha: erode by 1px, then soft ramp on near-bg edge pixels
  const alpha = Buffer.alloc(N);
  for (let p = 0; p < N; p++) {
    if (isBg[p]) { alpha[p] = 0; continue; }
    const x = p % W, y = (p / W) | 0;
    let edge = false;
    for (const q of [p - 1, p + 1, p - W, p + W]) if (q >= 0 && q < N && isBg[q]) edge = true;
    if (edge && (x > 0 && x < W - 1)) alpha[p] = Math.max(0, Math.min(255, (dist[p] - T * 0.6) * 6));
    else alpha[p] = 255;
  }
  const softA = await sharp(alpha, { raw: { width: W, height: H, channels: 1 } }).blur(0.6).extractChannel(0).raw().toBuffer();
  // decontaminate: pull edge colors away from the grey background
  const rgba = Buffer.alloc(N * 4);
  for (let p = 0; p < N; p++) {
    const a = softA[p] / 255;
    for (let c = 0; c < 3; c++) {
      let v = data[p * 3 + c];
      if (a > 0 && a < 0.98) v = Math.max(0, Math.min(255, (v - bg[c] * (1 - a) * 0.6) / (1 - (1 - a) * 0.6)));
      rgba[p * 4 + c] = v;
    }
    rgba[p * 4 + 3] = softA[p];
  }
  await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).png().toFile(out);
  return out;
}

// Largest connected alpha component bbox inside a cell (drops stray specks from neighbours)
async function trimCell(img, left, top, width, height) {
  const { data, info } = await img.clone().extract({ left, top, width, height }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, A = (x, y) => data[(y * W + x) * 4 + 3];
  const label = new Int32Array(W * H).fill(-1);
  const comps = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (label[i] !== -1 || A(x, y) < 8) continue;
    const c = { id: comps.length, count: 0, minX: x, maxX: x, minY: y, maxY: y, edge: false };
    const stack = [i]; label[i] = c.id;
    while (stack.length) {
      const j = stack.pop(); const jx = j % W, jy = (j / W) | 0; c.count++;
      if (jx < c.minX) c.minX = jx; if (jx > c.maxX) c.maxX = jx; if (jy < c.minY) c.minY = jy; if (jy > c.maxY) c.maxY = jy;
      if (jx === 0 || jy === 0 || jx === W - 1 || jy === H - 1) c.edge = true;
      for (const [nx, ny] of [[jx + 1, jy], [jx - 1, jy], [jx, jy + 1], [jx, jy - 1]]) {
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const k = ny * W + nx;
        if (label[k] === -1 && A(nx, ny) >= 8) { label[k] = c.id; stack.push(k); }
      }
    }
    comps.push(c);
  }
  if (!comps.length) return null;
  const best = comps.reduce((a, b) => (b.count > a.count ? b : a));
  // keep: the main object + detached details (flags, crystals) that don't touch the cell edge and aren't specks
  const keep = new Uint8Array(comps.length);
  for (const c of comps) keep[c.id] = c === best || (!c.edge && c.count > 30) ? 1 : 0;
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (const c of comps) if (keep[c.id]) { x0 = Math.min(x0, c.minX); y0 = Math.min(y0, c.minY); x1 = Math.max(x1, c.maxX); y1 = Math.max(y1, c.maxY); }
  const out = Buffer.from(data);
  for (let p = 0; p < W * H; p++) if (label[p] !== -1 && !keep[label[p]]) out[p * 4 + 3] = 0;
  return sharp(out, { raw: { width: W, height: H, channels: 4 } }).extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }).png().toBuffer();
}

async function cut(id) {
  const sheet = byId[id];
  const raw = path.join(RAW, id + '.png');
  const cutFile = path.join(CUT, id + '.png');
  if (!fs.existsSync(cutFile) || fs.statSync(cutFile).mtimeMs < fs.statSync(raw).mtimeMs) {
    if (process.env.BG === 'fal') await removeBg(raw, cutFile); else await removeBgLocal(raw, cutFile);
  }
  const img = sharp(cutFile);
  const { width, height } = await img.metadata();
  const [cols, rows] = sheet.grid;
  const cw = Math.floor(width / cols), ch = Math.floor(height / rows);
  const dir = path.join(ASSETS, sheet.group);
  fs.mkdirSync(dir, { recursive: true });
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const name = sheet.names[r * cols + c];
    if (!name) continue;
    const buf = await trimCell(img, c * cw, r * ch, cw, ch);
    if (!buf) { console.warn('  empty cell', name); continue; }
    const maxSide = sheet.group === 'icons' ? 192 : sheet.group === 'buildings' || sheet.group === 'guilds' || sheet.group === 'terrain' ? 900 : 512;
    await sharp(buf).resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true }).webp({ quality: 92, alphaQuality: 100 }).toFile(path.join(dir, name + '.webp'));
    console.log(`  ${sheet.group}/${name}.webp`);
  }
}

async function texture(name, prompt) {
  const input = { prompt: `Seamless tileable top-down texture, viewed straight from above, flat even lighting, no perspective, no objects, no text: ${prompt}. Stylized hand-painted fantasy mobile game texture, rich colors.`, num_images: 1, aspect_ratio: '1:1', output_format: 'png', resolution: '1K' };
  const res = await fal.subscribe(MODEL, { input });
  const raw = path.join(RAW, 'tex_' + name + '.png');
  await download(res.data.images[0].url, raw);
  // mirror-tile to guarantee seamlessness
  const base = await sharp(raw).resize(512, 512).toBuffer();
  const flop = await sharp(base).flop().toBuffer(), flip = await sharp(base).flip().toBuffer(), both = await sharp(base).flip().flop().toBuffer();
  fs.mkdirSync(path.join(ASSETS, 'textures'), { recursive: true });
  await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#000' } })
    .composite([{ input: base, left: 0, top: 0 }, { input: flop, left: 512, top: 0 }, { input: flip, left: 0, top: 512 }, { input: both, left: 512, top: 512 }])
    .webp({ quality: 88 }).toFile(path.join(ASSETS, 'textures', name + '.webp'));
  console.log(`texture ${name}`);
}

async function manifest() {
  const out = {};
  for (const group of fs.readdirSync(ASSETS)) {
    const dir = path.join(ASSETS, group);
    if (!fs.statSync(dir).isDirectory() || group === 'samples') continue;
    out[group] = {};
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.webp'))) {
      const m = await sharp(path.join(dir, f)).metadata();
      out[group][f.replace('.webp', '')] = { src: `${group}/${f}`, w: m.width, h: m.height };
    }
  }
  fs.writeFileSync(path.join(ASSETS, 'manifest.json'), JSON.stringify(out, null, 1));
  console.log('manifest:', Object.entries(out).map(([g, v]) => `${g}=${Object.keys(v).length}`).join(' '));
}

const [cmd, ...args] = process.argv.slice(2);
const run = async (fn, ids) => {
  const results = await Promise.allSettled(ids.map(fn));
  results.forEach((r, i) => r.status === 'rejected' && console.error(`FAILED ${ids[i]}: ${r.reason?.message || r.reason}${r.reason?.body ? ' ' + JSON.stringify(r.reason.body).slice(0, 300) : ''}`));
};
if (cmd === 'gen') await run(gen, args);
else if (cmd === 'cut') await run(cut, args);
else if (cmd === 'texture') await texture(args[0], args[1]);
else if (cmd === 'manifest') await manifest();
else console.log('commands: gen | cut | texture | manifest');
