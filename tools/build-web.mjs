// Builds the public harbor: a static copy of public/ that talks to the relay only.
// Agent activity never reaches this site; it has no server, WebSocket or /api, and it
// holds no Supabase URL or key: the relay (relay/CONTRACT.md) keeps those.
//   SWARM_RELAY_URL=https://<relay origin> node tools/build-web.mjs
//     -> dist-web/ (+ vercel.json at the repo root)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { relayUrl, captchaSiteKey, webHeaders, legacySupabaseNotice } from '../server/multiplayer-config.mjs';
import { vendorFile, PIXI_PATH } from '../server/vendor.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function buildWeb({ out = path.join(ROOT, 'dist-web'), env = process.env, root = ROOT, vercelFile = null } = {}) {
  const notice = legacySupabaseNotice(env);
  const relay = relayUrl(env);
  if (!relay) {
    throw new Error('Relay settings missing. Set SWARM_RELAY_URL to the relay origin (https://…), or fill in ' +
      'DEFAULT_RELAY_URL in server/multiplayer-config.mjs.' + (notice ? ' ' + notice : ''));
  }
  const captcha = captchaSiteKey(env);
  // Exactly these fields reach the browser.
  const config = { mode: 'web', relay, ...(captcha && { captchaSiteKey: captcha }) };

  const pub = path.join(root, 'public');
  out = path.resolve(out);
  if (out === path.resolve(root) || out === pub || pub.startsWith(out + path.sep)) throw new Error('Refusing to build into ' + out);
  const pixi = vendorFile(root, ...PIXI_PATH);
  if (!pixi) throw new Error('pixi.js is not installed. Run npm ci.');

  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(pub, out, { recursive: true });
  fs.mkdirSync(path.join(out, 'vendor'));
  fs.copyFileSync(pixi, path.join(out, 'vendor', 'pixi.mjs'));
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
  return { config, headers, notice };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { config, notice } = buildWeb({ vercelFile: path.join(ROOT, 'vercel.json') });
    if (notice) console.warn(notice);
    console.log(`Built dist-web/ for relay ${config.relay}${config.captchaSiteKey ? ' with Turnstile' : ''}.`);
  } catch (e) {
    console.error('build:web failed: ' + e.message);
    process.exit(1);
  }
}
