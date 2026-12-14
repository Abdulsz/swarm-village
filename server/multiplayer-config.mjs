import fs from 'node:fs';

// Only a Supabase Cloud origin and browser-safe publishable key may reach the UI.
export function multiplayerConfig(file, env = process.env) {
  let url = env.SWARM_SUPABASE_URL, key = env.SWARM_SUPABASE_PUBLISHABLE_KEY;
  if (url === undefined && key === undefined) {
    try { ({ url, key } = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))); }
    catch { return null; }
  }
  if (typeof url !== 'string' || !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url)) return null;
  if (typeof key !== 'string' || !/^sb_publishable_[a-zA-Z0-9_-]{20,150}$/.test(key)) return null;
  return { url, key };
}

export function contentPolicy(port, config) {
  const remote = config ? ' ' + config.url : '';
  return [
    "default-src 'self'", "script-src 'self' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: blob:",
    "connect-src 'self' data: ws://127.0.0.1:" + port + " ws://localhost:" + port + remote,
    "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'",
    "frame-ancestors 'none'", "form-action 'none'",
  ].join('; ');
}
