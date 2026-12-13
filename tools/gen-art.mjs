// Generates village art with fal.ai.
// usage: node tools/gen-art.mjs samples [model]
// Reads FAL_KEY from the environment, or from the Windows user environment if this process didn't inherit it.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'assets', 'samples');

function falKey() {
  if (process.env.FAL_KEY) return process.env.FAL_KEY;
  if (process.platform === 'win32') {
    try { return execFileSync('powershell', ['-NoProfile', '-Command', '[Environment]::GetEnvironmentVariable("FAL_KEY","User")'], { encoding: 'utf8' }).trim(); } catch {}
  }
  throw new Error('FAL_KEY not set');
}
const KEY = falKey();

export const STYLE =
  'Polished stylized 3D mobile strategy game asset, premium quality, hand-painted textures, chunky rounded proportions, ' +
  'soft warm sunlight from the top-left with gentle ambient occlusion, vibrant saturated colors, isometric three-quarter view from above, ' +
  'clean readable silhouette, single object centered, isolated on a plain flat pale grey background, no text, no logo, no watermark';

const SAMPLES = {
  townhall: 'A grand fantasy village town hall keep: stone walls, blue slate roof, two round corner towers with conical blue roofs, golden trims, large arched wooden double door, glowing warm windows, a waving golden banner on top, sitting on a small square grass base.',
  workshop: 'A small cozy fantasy workshop cottage: cream plaster walls with timber beams, red clay tiled roof, stone chimney with a wisp of smoke, wooden door, warm glowing window, a little workbench with tools beside it, sitting on a small square grass base.',
  hero_knight: 'A cute heroic fantasy paladin character, full body, chibi proportions with a big head, steel helmet with a red plume, blue tabard with gold trim over armor, holding a scroll and a quill, confident friendly smile, standing three-quarter pose facing the viewer.',
  hero_alchemist: 'A cute fantasy alchemist character, full body, chibi proportions with a big head, flowing purple robes, brass goggles pushed up on the forehead, leather satchel, holding up a bubbling green potion flask, mischievous grin, standing three-quarter pose facing the viewer.',
};

async function generate(model, prompt, file) {
  const body = model.includes('flux')
    ? { prompt: `${STYLE}. ${prompt}`, aspect_ratio: '1:1', num_images: 1, output_format: 'png', safety_tolerance: '2' }
    : { prompt: `${STYLE}. ${prompt}`, aspect_ratio: '1:1', num_images: 1, output_format: 'png' };
  const r = await fetch(`https://fal.run/${model}`, { method: 'POST', headers: { Authorization: `Key ${KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${model} ${r.status}: ${text.slice(0, 300)}`);
  const url = JSON.parse(text).images?.[0]?.url;
  if (!url) throw new Error('no image in response: ' + text.slice(0, 200));
  const img = Buffer.from(await (await fetch(url)).arrayBuffer());
  fs.writeFileSync(file, img);
  return file;
}

const [mode = 'samples', model = 'fal-ai/nano-banana-pro'] = process.argv.slice(2);
if (mode === 'samples') {
  fs.mkdirSync(OUT, { recursive: true });
  const tag = model.split('/').slice(1).join('-');
  const results = await Promise.allSettled(Object.entries(SAMPLES).map(([name, p]) => generate(model, p, path.join(OUT, `${name}__${tag}.png`))));
  for (const r of results) console.log(r.status === 'fulfilled' ? 'saved ' + path.relative(ROOT, r.value) : 'FAILED ' + r.reason.message);
}
