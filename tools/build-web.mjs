// Builds the public harbor: a static copy of public/ that talks to Supabase only.
// Agent activity never reaches this site; it has no server, WebSocket or /api.
//   node tools/build-web.mjs        -> dist-web/ (+ vercel.json at the repo root)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { multiplayerConfig, captchaSiteKey, webHeaders } from '../server/multiplayer-config.mjs';
import { vendorFile, PIXI_PATH, SUPABASE_PATH } from '../server/vendor.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function buildWeb({ out = path.join(ROOT, 'dist-web'), env = process.env, root = ROOT,
  clientFile = path.join(root, 'supabase', '.temp', 'village-client.json'), vercelFile = null } = {}) {
  const supabase = multiplayerConfig(clientFile, env);
  if (!supabase) throw new Error('Supabase settings missing or invalid. Set SWARM_SUPABASE_URL (https://<ref>.supabase.co) and ' +
    'SWARM_SUPABASE_PUBLISHABLE_KEY (sb_publishable_…). Secret and service-role keys are refused.');
  const captcha = captchaSiteKey(env);
  // Exactly these fields reach the browser.
  const config = { mode: 'web', url: supabase.url, key: supabase.key, ...(captcha && { captchaSiteKey: captcha }) };

  const pub = path.join(root, 'public');
  out = path.resolve(out);
  if (out === path.resolve(root) || out === pub || pub.startsWith(out + path.sep)) throw new Error('Refusing to build into ' + out);
  const vendor = [['pixi.mjs', PIXI_PATH], ['supabase.js', SUPABASE_PATH]].map(([name, parts]) => {
    const file = vendorFile(root, ...parts);
    if (!file) throw new Error(parts.slice(0, -2).join('/') + ' is not installed. Run npm ci.');
    return [name, file];
  });

  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(pub, out, { recursive: true });
  fs.mkdirSync(path.join(out, 'vendor'));
  for (const [name, file] of vendor) fs.copyFileSync(file, path.join(out, 'vendor', name));
  fs.writeFileSync(path.join(out, 'config.json'), JSON.stringify(config) + '\n');

  const headers = webHeaders(config);
  // Netlify and Cloudflare Pages read _headers from the output directory.
  fs.writeFileSync(path.join(out, '_headers'), '/*\n' + Object.entries(headers).map(([k, v]) => `  ${k}: ${v}\n`).join('') +
    '/config.json\n  Cache-Control: no-cache\n');

  if (vercelFile) {
    // Vercel reads vercel.json before the build runs, so it must be committed with the right CSP.
    const vercel = JSON.stringify({
      buildCommand: 'npm run build:web', outputDirectory: 'dist-web', framework: null,
      headers: [
        { source: '/(.*)', headers: Object.entries(headers).map(([key, value]) => ({ key, value })) },
        { source: '/config.json', headers: [{ key: 'Cache-Control', value: 'no-cache' }] },
      ],
    }, null, 2) + '\n';
    const before = fs.existsSync(vercelFile) ? fs.readFileSync(vercelFile, 'utf8') : null;
    if (before !== vercel) {
      if (env.VERCEL) throw new Error('vercel.json is out of date for these settings. Run npm run build:web locally and commit vercel.json.');
      fs.writeFileSync(vercelFile, vercel);
    }
  }
  return { config, headers };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { config } = buildWeb({ vercelFile: path.join(ROOT, 'vercel.json') });
    console.log(`Built dist-web/ for ${config.url}${config.captchaSiteKey ? ' with Turnstile' : ''}.`);
  } catch (e) {
    console.error('build:web failed: ' + e.message);
    process.exit(1);
  }
}
