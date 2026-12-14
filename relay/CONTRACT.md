# Relay contract (v1)

The relay is a Cloudflare Worker that sits between every client and Supabase. Clients never receive a Supabase key. The relay holds the project URL and publishable key as Worker secrets and forwards a fixed set of auth calls and RPCs.

Clients:
- **Local app:** the page calls its own server at `/relay/...` (CSP `connect-src 'self'`). The local Node server forwards those requests to `SWARM_RELAY_URL`, so the browser never contacts the relay directly.
- **Public site:** the page calls the relay origin directly. The relay allows that origin through CORS.

## Endpoints

All bodies are JSON (`content-type: application/json`) and at most 8 KiB. Every response is JSON with `cache-control: no-store`.

| Method and path | Auth | Body | Success |
| --- | --- | --- | --- |
| `GET /v1/health` | none | — | `200 {"ok":true,"version":"<relay version>"}` |
| `POST /v1/auth/guest` | none | `{"captchaToken"?: string}` | `200 Session` |
| `POST /v1/auth/password` | none | `{"email","password","captchaToken"?}` | `200 Session` |
| `POST /v1/auth/signup` | none | `{"email","password","captchaToken"?}` | `200 Session`, or `200 {"confirmation":true}` when email confirmation is pending |
| `POST /v1/auth/refresh` | none | `{"refresh_token": string}` | `200 Session` |
| `POST /v1/auth/logout` | Bearer | `{}` | `204` |
| `POST /v1/rpc/<name>` | Bearer | the RPC's named parameters | `200 <RPC JSON result>`, or `204` for void RPCs |

`Session` = `{"access_token","refresh_token","expires_at": <unix seconds>,"user":{"id": uuid,"is_anonymous": boolean}}`. Nothing else from Supabase's auth response is passed through.

Bearer = `Authorization: Bearer <access_token>`. The relay forwards it unchanged so `auth.uid()` keeps working in the database.

Allowed RPC names (anything else is `404 {"code":"not_found"}`):
`village_me, village_save, village_build, village_list, village_sync, village_say, village_leave, village_kick, village_commons, village_match, village_skip, village_unmatch, village_block, village_town_share, village_town`

## Errors

Error bodies are always `{"code": string, "message": string}` and never contain upstream details beyond these two fields.
- Supabase PostgREST and Auth errors keep their `code` (for example `PT429`, `PT403`, `P0002`, `22023`, `invalid_credentials`, `captcha_failed`) and HTTP status, so the client's existing error mapping is unchanged.
- Relay errors: `400 bad_request`, `401 unauthorized` (missing or malformed bearer), `404 not_found`, `405 method_not_allowed`, `413 payload_too_large`, `415 unsupported_media_type`, `429 rate_limited` (with `retry-after`), `403 captcha_failed`, `502 upstream_error`, `503 not_configured`.

## Abuse controls in the relay

- **Turnstile:** when `TURNSTILE_SECRET` is set, `/v1/auth/guest`, `/v1/auth/password` and `/v1/auth/signup` verify `captchaToken` with Cloudflare siteverify (checking `success` and `hostname` against `TURNSTILE_HOSTNAMES`) before calling Supabase. Supabase's own CAPTCHA setting must then be OFF, because a token can be used only once. When `TURNSTILE_SECRET` is unset, the relay refuses auth with `503 not_configured` unless `ALLOW_NO_CAPTCHA=1` (development only).
- **Rate limits** (Workers rate limiting bindings, keyed by client IP from `cf-connecting-ip`): auth 10 per 60 s, RPC 240 per 60 s. Per-account limits stay in the database.
- **CORS:** only origins listed in `ALLOWED_ORIGINS` (comma-separated, exact match) get CORS headers. Requests without an `Origin` header (the local server) are allowed. A disallowed `Origin` gets `403 {"code":"forbidden_origin"}`.
- No cookies are read or set. Request headers other than `authorization` and `content-type` are not forwarded upstream.

## Configuration

Worker secrets: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `TURNSTILE_SECRET`. Vars: `ALLOWED_ORIGINS`, `TURNSTILE_HOSTNAMES`, `ALLOW_NO_CAPTCHA`.

Client-side settings:
- Local app: `SWARM_RELAY_URL` (https origin, validated), with a default compiled into `server/multiplayer-config.mjs` once the relay is deployed. `/config.json` returns `{"mode":"local","relay":"/relay","captchaSiteKey"?}`.
- Public build: `SWARM_RELAY_URL` at build time. `/config.json` returns `{"mode":"web","relay":"https://<relay origin>","captchaSiteKey"?}`, and the CSP `connect-src` is `'self' <relay origin>`.

Rotate the old publishable key (earlier builds shipped it to browsers) **before** turning Supabase's own CAPTCHA off; see relay/README.md for the order.
