# Hosted web build (unadvertised)

Not part of the product: Swarm Village is installed into a builder's workspace, and chat happens from the local app. This static build is kept for possible future use. It is deployed at https://swarm-village.vercel.app but not linked from the app or the README, and invite links were removed.

## What it is

The public harbor is a static copy of the village that anyone can open from a link to chat with other builders, for example while their subagents run. It talks only to the relay, a Cloudflare Worker that holds the Supabase settings and forwards a fixed set of sign-in calls and database functions ([relay/CONTRACT.md](relay/CONTRACT.md)). The page never receives a Supabase URL or key. Agent activity stays on each builder's computer: the public site has no hook server, never opens a WebSocket, never calls `/api/*`, and its Content Security Policy only allows connections to its own origin and the relay (no `ws:` and no `localhost`). Visitors see the island, the harbor and chat; the roster, sessions, agent stats and live guild construction are hidden.

### Build

```sh
SWARM_RELAY_URL=https://<relay origin> npm run build:web
```

This writes `dist-web/` (static files, `/vendor/pixi.mjs`, `/config.json` and a `_headers` file) and updates `vercel.json` in the repository root. Without the variable the build uses `DEFAULT_RELAY_URL` from `server/multiplayer-config.mjs`, and fails if neither is set or the value isn't a bare `https://` origin. `config.json` contains only `mode`, `relay` and, if set, `captchaSiteKey`. The relay must list the public site's origin in its `ALLOWED_ORIGINS`.

| Variable | Purpose |
| --- | --- |
| `SWARM_RELAY_URL` | Relay origin, such as `https://relay.example.com` (no path) |
| `SWARM_CAPTCHA_SITE_KEY` | Optional Cloudflare Turnstile site key. Adds the widget to guest chat, sign-in and sign-up, and allows `challenges.cloudflare.com` in the policy's `script-src` and `frame-src` |

The security headers are the same everywhere: a strict CSP (`'unsafe-eval'` is kept only because PixiJS compiles shader code at runtime), HSTS, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, a `Permissions-Policy` that denies camera, microphone and geolocation, and `Cross-Origin-Opener-Policy: same-origin`.

### Deploy

The site must be served from the root of its domain.

- **Vercel:** import the repository. `vercel.json` sets the build command, the `dist-web` output and the headers. Set the variables above in the project settings. Vercel reads `vercel.json` before building, so run `npm run build:web` locally with the same settings and commit `vercel.json` whenever the relay origin or captcha key changes; a build on Vercel with a stale `vercel.json` fails instead of serving the wrong policy.
- **Netlify / Cloudflare Pages:** build command `npm run build:web`, publish directory `dist-web`, and the same variables. Both apply `dist-web/_headers`.

### Relay and Supabase dashboard

Order matters: the old publishable key was shipped to browsers (and is in git history), so it must be dead before Supabase stops checking CAPTCHA. Full steps: [relay/README.md](relay/README.md).

1. Deploy the relay (`relay/`) with a **new** publishable key (Project Settings → API Keys), then delete the old key. Give it the project URL and publishable key as Worker secrets, `ALLOWED_ORIGINS` set to the public domain, and `TURNSTILE_SECRET` from the same Turnstile widget whose site key is in `SWARM_CAPTCHA_SITE_KEY`. Add your public domain, `localhost` and `127.0.0.1` to the widget's hostnames (local villages that use the relay need `SWARM_CAPTCHA_SITE_KEY` too).
2. **Only after the old key is deleted**, Supabase → Authentication → Attack Protection: turn Supabase's own CAPTCHA protection **off**, and raise the per-IP auth rate limits (all traffic now comes from Cloudflare). The relay verifies Turnstile tokens, and a token can be used only once.
3. **Authentication → URL Configuration:** set **Site URL** to the public domain (`https://harbor.example.com`) and add it to **Redirect URLs**, so confirmation emails return to the public site. Keep **Confirm email** on.
4. Allow anonymous sign-ins if you want guest chat without an account.
