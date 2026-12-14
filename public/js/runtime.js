// Where this page runs. The local server answers /config.json with mode 'local'; the public static
// site ships one with mode 'web' and has no server behind it, so it must never open the WebSocket
// or call /api/*.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const text = (v, re) => (typeof v === 'string' && re.test(v) ? v : null);

export async function loadRuntime() {
  const raw = await fetch('/config.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null) || {};
  const web = raw.mode === 'web';
  const url = text(raw.url, /^https:\/\/[a-z0-9]{20}\.supabase\.co$/), key = text(raw.key, /^sb_publishable_[\w-]{20,150}$/);
  return {
    web,
    multiplayer: url && key ? { url, key } : null,
    captchaSiteKey: text(raw.captchaSiteKey, /^[0-3]x[\w-]{20,64}$/),
    // Invite links point at the public site: this origin when we are it, else the configured one.
    publicUrl: web ? location.origin : text(raw.publicUrl, /^https:\/\/[^/\s]+$/),
  };
}

// #visit=<island id>: a fragment, so the island id is never sent to any server.
export function inviteFromHash(hash = location.hash) {
  const m = /^#visit=(.+)$/.exec(hash);
  return m && UUID.test(m[1]) ? m[1].toLowerCase() : null;
}
export const inviteLink = (site, id) => (site && UUID.test(id) ? `${site}/#visit=${id}` : null);
