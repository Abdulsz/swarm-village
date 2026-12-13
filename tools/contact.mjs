// Contact sheet of all sprites in a group on a green backdrop, for QA. usage: node tools/contact.mjs <group...> <out.jpg>
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
const args = process.argv.slice(2); const out = args.pop();
const files = args.flatMap((g) => fs.readdirSync(`public/assets/${g}`).filter((f) => f.endsWith('.webp')).map((f) => `public/assets/${g}/${f}`));
const cell = 220, cols = 6, rows = Math.ceil(files.length / cols);
const comps = [];
for (let i = 0; i < files.length; i++) {
  const buf = await sharp(files[i]).resize(cell - 16, cell - 16, { fit: 'inside' }).toBuffer();
  comps.push({ input: buf, left: (i % cols) * cell + 8, top: Math.floor(i / cols) * cell + 8 });
}
await sharp({ create: { width: cols * cell, height: rows * cell, channels: 3, background: '#6fb63f' } }).composite(comps).jpeg({ quality: 82 }).toFile(out);
console.log(files.map((f, i) => `${i}:${path.basename(f, '.webp')}`).join(' '));
