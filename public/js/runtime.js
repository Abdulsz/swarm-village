// Where this page runs. The local server answers /config.json with mode 'local'; the public static
// site ships one with mode 'web' and has no server behind it, so it must never open the WebSocket
// or call /api/*.
const text = (v, re) => (typeof v === 'string' && re.test(v) ? v : null);

export async function loadRuntime() {
  // Email confirmation links can return with tokens in the fragment. They are never used
  // here, so remove them from the address bar and history at once.
  if (/(^#|&)(access_token|refresh_token|provider_token|error_description)=/.test(location.hash)) {
    history.replaceState(null, '', location.pathname + location.search);
  }
  const raw = await fetch('/config.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null) || {};
  const web = raw.mode === 'web';
  // The relay is the only multiplayer endpoint: the local server's own /relay proxy, or the relay's
  // https origin on the public site. No Supabase URL or key ever reaches the page.
  const relay = web ? text(raw.relay, /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i) : text(raw.relay, /^\/relay$/);
  return {
    web,
    multiplayer: relay ? { relay, relayId: web ? undefined : text(raw.relayId, /^[0-9a-f]{16}$/) || undefined } : null,
    captchaSiteKey: text(raw.captchaSiteKey, /^[0-3]x[\w-]{20,64}$/),
  };
}
