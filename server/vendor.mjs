import fs from 'node:fs';
import path from 'node:path';

// Dependencies may be hoisted above this package, so walk up from root.
export function vendorFile(root, ...parts) {
  for (let dir = root; ; dir = path.dirname(dir)) {
    const f = path.join(dir, 'node_modules', ...parts);
    if (fs.existsSync(f)) return f;
    if (path.dirname(dir) === dir) return null;
  }
}
export const PIXI_PATH = ['pixi.js', 'dist', 'pixi.mjs'];
export const SUPABASE_PATH = ['@supabase', 'supabase-js', 'dist', 'umd', 'supabase.js'];
