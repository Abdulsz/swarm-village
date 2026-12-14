# Swarm Village relay

A Cloudflare Worker that sits between every Swarm Village client and Supabase. Clients never receive a Supabase key. The request and response shapes are in [CONTRACT.md](CONTRACT.md). The Worker is plain JavaScript in [src/index.js](src/index.js): no build step and no runtime dependencies. Wrangler is its only dev dependency.

## Live deployment

- Relay: https://swarm-village-relay.zakariatimalma.workers.dev (Worker `swarm-village-relay`)
- Public site: https://swarm-village.vercel.app (Vercel project `swarm-village`)
- Turnstile widget "Swarm Village harbor" (site key `0x4AAAAAAGvMILoN1rUPABZ-`) covers the site, `localhost` and `127.0.0.1`.
- The relay holds the project's legacy anon key, which was never shipped to clients. The `default` publishable key (`sb_publishable_1R…`) was, so disable it (see below).
- Local installs use this relay unless `SWARM_RELAY_URL` names another one, or `off`.

## Deploy

From this folder:

```sh
npm i
npx wrangler login
npx wrangler secret put SUPABASE_URL              # https://<project-ref>.supabase.co
npx wrangler secret put SUPABASE_PUBLISHABLE_KEY  # sb_publishable_... (a NEW key, see below)
npx wrangler secret put TURNSTILE_SECRET          # the Turnstile widget's secret key
npx wrangler deploy
```

Before you deploy, edit `[vars]` in [wrangler.toml](wrangler.toml):

- `ALLOWED_ORIGINS`: comma-separated browser origins that may call the relay directly, matched exactly, for example `https://village.example,https://www.village.example`. Leave it empty if only the local app uses the relay, because the local Node server sends no `Origin` header.
- `TURNSTILE_HOSTNAMES`: the hostnames siteverify may report, for example `village.example,localhost,127.0.0.1`. When `TURNSTILE_SECRET` is set and this is empty, auth returns `503 not_configured`.
- `ALLOW_NO_CAPTCHA`: keep it at `"0"`. Set `"1"` only for local `wrangler dev` without Turnstile.

`npx wrangler deploy --dry-run --outdir dist` checks the configuration without logging in. `npm test` (or `node --test test/relay.test.mjs` from the repository root) runs the Worker's tests against stubbed Supabase and Turnstile responses.

For `npx wrangler dev`, put the three secrets in `relay/.dev.vars`, which git ignores. Rate limiting bindings work in local dev. If a binding is missing, the relay skips that limit.

Then point clients at the Worker's URL: set `SWARM_RELAY_URL` for the local app and the web build (see CONTRACT.md).

## Supabase dashboard

Do these in order. The order matters: the old publishable key was shipped to browsers (and is in this repository's git history), so it must be dead before Supabase stops checking CAPTCHA itself.

1. **Rotate the publishable key first.** Under **Project Settings → API Keys**, create a new publishable key and store it only in the relay with `wrangler secret put SUPABASE_PUBLISHABLE_KEY`, then `wrangler deploy`. Delete the old key once the relay works. From now on no client ever sees a key.
2. **Authentication → Attack Protection → CAPTCHA protection: OFF.** The relay verifies Turnstile itself, and a Turnstile token can be redeemed only once. If Supabase also checked it, every sign-in would fail with `captcha_failed`.
3. **Authentication → Rate Limits: raise the per-IP limits** (anonymous sign-ins, sign-ups, token refreshes). Every request now reaches Supabase from Cloudflare's IP addresses, so the default per-IP limits would let one abuser lock out everyone. The relay's per-client limits (`AUTH_LIMIT` 10 per minute, `RPC_LIMIT` 240 per minute, IPv6 grouped by /64) and the database's per-account limits take over.
4. **Authentication → Sign In / Providers → Allow anonymous sign-ins: ON** if you offer guest chat. The relay maps guests to `POST /auth/v1/signup` with an empty body, which Supabase treats as an anonymous sign-in.
5. Keep **Email** enabled, along with the remaining "Going public" items in [../supabase/README.md](../supabase/README.md): leaked-password protection, URL configuration and Data API exposure.

The relay's allowlist is a convenience, not the security boundary: the database grants (`authenticated` may execute only the village RPCs) are. Keep them that way.

## Turnstile and the local app

The relay checks the `hostname` that siteverify reports against `TURNSTILE_HOSTNAMES`. That hostname belongs to the page where the widget ran:

- **Public site:** your domain, for example `village.example`. A widget hostname also covers its subdomains.
- **Local app:** the page is served from `http://127.0.0.1:<port>` (or `localhost`), so siteverify reports `127.0.0.1` or `localhost`. Ports are never part of the hostname.

Cloudflare's testing docs say you may add local domains (`localhost`, `127.0.0.1`) to a widget's hostname list under **Turnstile → widget → Settings → Hostname Management**. They also recommend that production sitekeys not allow local domains. Widgets created through Cloudflare's guided setup add `localhost` and `127.0.0.1` automatically. The Hostname Management page itself only describes FQDNs. If the dashboard rejects `127.0.0.1`, use `localhost`, and open the local app at `http://localhost:<port>` (the local server accepts both host names).

The relay has one `TURNSTILE_SECRET`, so a single widget must cover both clients. Its hostname list should hold the public domain plus `localhost` and `127.0.0.1`. List the same names in `TURNSTILE_HOSTNAMES`. This doesn't weaken the check much. Anyone could already solve the challenge on your public page, and a token from a local page still needs a real solve, is single-use, and is rate limited per IP.

For development without a real widget, use Cloudflare's dummy sitekey and secret. They work on any domain, including `localhost` and `127.0.0.1`, but siteverify then always reports `example.com`, so add `example.com` to `TURNSTILE_HOSTNAMES` in `.dev.vars`/`[vars]` only while testing. You can also leave `TURNSTILE_SECRET` unset and set `ALLOW_NO_CAPTCHA = "1"` in development.

## What the relay forwards

| Client call | Upstream |
| --- | --- |
| `POST /v1/auth/guest` | `POST /auth/v1/signup` with `{}` (anonymous) |
| `POST /v1/auth/password` | `POST /auth/v1/token?grant_type=password` with `{email, password}` |
| `POST /v1/auth/signup` | `POST /auth/v1/signup` with `{email, password}` |
| `POST /v1/auth/refresh` | `POST /auth/v1/token?grant_type=refresh_token` with `{refresh_token}` |
| `POST /v1/auth/logout` | `POST /auth/v1/logout?scope=local` with the client's bearer |
| `POST /v1/rpc/<name>` | `POST /rest/v1/rpc/<name>` with the client's bearer (15 allowlisted names) |

Every upstream call carries `apikey: SUPABASE_PUBLISHABLE_KEY` and times out after 8 seconds (`502 upstream_error`). Auth calls also send `x-supabase-api-version: 2024-01-01`, so GoTrue errors arrive as `{code, msg}`. No other client header is forwarded. The relay reduces auth responses to the contract's `Session`. Errors keep their upstream status and `code`. Messages are trimmed to 200 printable characters, and on 5xx responses they are replaced with a generic text. A logout whose session is already gone (401, 403 or 404 upstream) returns `204`, as supabase-js does.
