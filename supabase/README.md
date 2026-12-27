# Multiplayer database

Swarm Village uses Supabase Auth for email and password accounts and for guest (anonymous) sign-ins, and fifteen Postgres functions through the Supabase Data API. Browsers never call Supabase directly and never receive its URL or key: every call goes through the relay ([relay/CONTRACT.md](../relay/CONTRACT.md)), a Cloudflare Worker that holds the project URL and publishable key as secrets and forwards a fixed list of auth endpoints and these functions. The local app reaches the relay through its own server's `/relay` proxy; the public site calls the relay origin. Presence, movement and chat use polling. Realtime publications and Docker are unnecessary for a hosted game.

## Connect a Supabase Cloud project

1. Enable email sign-in in the project's Auth settings. If confirmation is enabled, players must confirm their address before signing in.
2. Apply every file in [migrations](migrations/) in filename order: [the multiplayer migration](migrations/20261213224500_village_multiplayer.sql), [the commons and moderation migration](migrations/20261213235000_village_commons_moderation.sql), [the shared towns migration](migrations/20261214000000_village_towns.sql), then [the online count migration](migrations/20261226235737_village_online.sql). Use `supabase db push` from a linked project, or paste each file into the SQL editor once. Keep `public` exposed in the Data API and `village_private` unexposed.
3. Deploy the relay with `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` as Worker secrets (see [relay/README.md](../relay/README.md)).
4. Set `SWARM_RELAY_URL` to the relay's `https://` origin and restart Swarm Village. Players on different computers must use the same relay to find each other.

Never give the relay a secret key, service role key or database password: it only needs the publishable key, and `auth.uid()` still comes from each player's own access token. Local single-player activity remains available without a relay. `SWARM_SUPABASE_URL`, `SWARM_SUPABASE_PUBLISHABLE_KEY` and `supabase/.temp/village-client.json` are no longer read.

## What other players can see

Each player has one profile and one current island across all tabs. A private island stays off the map. Visiting another island reveals the player's ID, display name, avatar and location to players in that room. Opening an island also shares the optional project title, description, HTTPS link and up to 16 buildings with signed-in players. Each building contains just a guild type and integer progress percentage. Avoid private information in profile fields, links and chat.

Any player, guests included, may also share a **town** with the builders they are chatting with: the same guild buildings (type and integer progress, at most 16) and nothing else, not the island's title, description, link or open state. A shared town is visible only while it is fresh (shared in the last two minutes) and only to players in the same room with a heartbeat in the last 30 seconds, or to the current one-to-one partner. They see a busy summary, `{working, total}`, next to the player and can open the buildings with `village_town`. Towns never appear in discovery. An island ban or a block in either direction hides a town completely. Leaving (`village_leave`) or sharing `null` stops sharing at once.

The database derives identity from `auth.uid()`. Tables in `village_private` have row-level security enabled and no direct client access. Only the `authenticated` role receives permission to call the public multiplayer functions. Every function sets `search_path = ''`, and the helpers in `village_private` cannot be executed by `public`, `anon`, `authenticated` or `service_role`.

Two fixed IDs address rooms that are not islands. Supabase Auth never assigns either to a user.

- `00000000-0000-0000-0000-000000000000`: the Harbor Commons.
- `ffffffff-ffff-ffff-ffff-ffffffffffff`: your current one-to-one pair (only for `village_say`).

| Function | Behavior |
| --- | --- |
| `village_me()` | Read your own profile, or receive `null` before the first save. |
| `village_save(…)` | Save your profile and explicitly open or close the island. Closing sends visitors home and deletes room messages. Ten saves per minute. Guests can't open an island (`PT403`). |
| `village_build(p_buildings)` | Update only the buildings of your currently open island. Not available to guests. |
| `village_list()` | Discover up to 100 other online open islands and their visitor counts. Once per 5 seconds; requires a profile. |
| `village_commons()` | `{id, name, players, …}`: headcount of the Harbor Commons. Once per 5 seconds; requires a profile. |
| `village_sync(p_island, p_x, p_y)` | Move and refresh presence. `p_island` is `null` or your own ID for home, the commons ID, or another open island. Returns `{island, hosting, players, messages, refused, match, online}`. `online` counts everyone with a heartbeat in the last 30 seconds, in any room, including you. Each player is `{id, name, avatar, x, y, busy}`. A refused destination falls back to home, and `refused` says why: `unavailable`, `banned` or `full` (a full room never turns away someone already in it). `match` is `null`, or `{state: waiting}`, or `{state: matched or partner_left, partner_left, room, partner: {id, name, avatar, busy}, messages}`. `busy` is `{working, total}` while that player shares a fresh town, otherwise `null`. |
| `village_say(p_island, p_body)` | Send one line of up to 240 characters to your current open room, the commons or your pair. |
| `village_kick(p_player)` | Send a visitor on your island home, delete their messages in your room and ban them from your island for 30 minutes. `PT404` if they're not on your island. |
| `village_match()` | Join the one-to-one queue. Returns `{status: waiting}` or `{status: matched, room, partner: {id, name, avatar, busy}}` at once if someone is waiting. |
| `village_skip()` | Leave the current pair and look for someone new. |
| `village_unmatch()` | Leave the queue and any pair. |
| `village_block(p_player)` | Block a player for 24 hours: you are never matched together, and a current pair with them ends. Shares the match budget. |
| `village_town_share(p_buildings)` | Share your town (`[{guild, progress}]`, the `village_build` format) or stop with `null`. Requires a profile; allowed for guests. |
| `village_town(p_player)` | `{id, name, avatar, buildings, working, total}` for a player in your room or your current partner whose town is fresh, or your own. Anything else (unknown player, not sharing, not with you, banned or blocked) is the same `PT404`. |
| `village_leave()` | Remove your presence, leave any pair and close your island. |

### Harbor Commons

The commons is always open and has no host, so a newcomer can chat immediately. It uses the same rules as islands: at most 100 players at once (`refused: full` beyond that), the last 50 messages, ten-minute retention, and only messages posted since you arrived. Messages store the author's name at the time of sending.

### One-to-one chat

Pairing is independent of where a player stands. `village_match` pairs the caller with the longest-waiting player who has sent a heartbeat in the last 30 seconds, skipping anyone they paired with in the last ten minutes (the last three partners are remembered), anyone banned from either one's island, anyone either one has blocked, and muted players. The queue uses `SELECT … FOR UPDATE SKIP LOCKED`, so a waiting player is never paired twice. Every heartbeat of a waiting player retries the match. A pair ends when a member skips or unmatches, or when a member's heartbeat lapses for 30 seconds; the other member then sees `partner_left` until they match again. Only the two members can read a pair's messages.

### Moderation and limits

The moderation tools are kicks, blocks and mutes:

- **Kick.** A host can remove a visitor with `village_kick`. The ban lasts 30 minutes and also keeps the two players out of each other's matches.
- **Block.** The commons and pairs have no host. Any player can `village_block` another for 24 hours: the two are never matched, and a current pair with them ends (the client then skips to someone new). Players can also mute others locally in the client.
- **Mute.** When three different accounts block the same player within an hour, that player is muted for an hour: `village_say` fails with `PT403` in the commons and in pairs, and they are not matched. They can still chat on islands, where the host can kick them.

Three throwaway accounts can mute someone for an hour, which is why CAPTCHA and the anonymous sign-in rate limit below matter.

Each account's limits are stored on its profile row, so changing rooms or tabs doesn't reset them. Limited calls fail with `PT429` (HTTP 429).

| Call | Limit |
| --- | --- |
| `village_sync` | One heartbeat per 1.5 seconds. Changing room is allowed sooner, up to 20 times a minute, as is the first heartbeat at least half a second after you speak, match, skip or block. Unbudgeted calls such as `village_unmatch` and `village_kick` never waive the limit. |
| `village_say` | One message per second and at most ten per 30 seconds. |
| `village_save` | Ten per minute. |
| `village_list`, `village_commons` | One each per five seconds. |
| `village_match`, `village_skip`, `village_block` | Twenty per minute in total. |
| `village_town_share` | One per three seconds. Stopping (`null`) is allowed sooner while a town is shared. |
| `village_town` | One per second. |

The client polls every two seconds while you have company and are active or have the chat open. It slows to five seconds when you are idle or alone, and to ten when both apply. Polling stops in a hidden tab, apart from a 20-second heartbeat for hosts and players in a pair.

### Guests

With anonymous sign-ins enabled, anyone can chat without an email address. A guest gets a name such as `Guest-4821` and a random avatar. Guests can chat in the commons, use one-to-one matching, visit islands and share a town, but they can't open an island or share its buildings. The database reads `is_anonymous` from the JWT. A guest's session is kept in `localStorage` and shared by every tab of the site, so opening tabs doesn't create more anonymous users. Email sessions stay per tab in `sessionStorage`. The tradeoff: all guest tabs are the same player, and signing out a guest signs out every guest tab.

`village_private.purge_guests()` deletes anonymous users idle for seven days (1,000 per run); their profiles, presence, pairs and messages cascade. The migration schedules it daily at 04:17 UTC with pg_cron, but only if the `pg_cron` extension is already enabled. Enable **Database → Extensions → pg_cron** before applying the migration, or run `select cron.schedule('village-purge-guests', '17 4 * * *', 'select village_private.purge_guests()');` afterwards. Clients can't call it.

Hosts can travel while keeping their islands open. A heartbeat expires after 30 seconds. A disconnected island disappears from discovery and needs fresh consent to reopen after expiry. An expired presence row can remain in the database until the next visit or explicit departure.

Players see at most 50 messages posted during their current visit and within the last ten minutes. About one send in ten, and one heartbeat in fifty, also runs a bounded cleanup: expired messages, ended pairs older than ten minutes, pairs both members abandoned, queue places of players whose heartbeat lapsed, and expired bans and blocks. On an idle server, older rows may stay stored until then or until a room closes. Deleting a Supabase Auth user cascades to their profile, presence, pairs, bans and messages.

## Going public

Before you share the link, check these settings in the Supabase dashboard:

1. **Authentication → Sign In / Providers → Email:** enable it and keep **Confirm email** on.
2. **CAPTCHA:** set the relay's `TURNSTILE_SECRET` (and `TURNSTILE_HOSTNAMES`) **before** you allow anonymous sign-ins. The client sends the Turnstile token to the relay's guest, sign-in and sign-up endpoints as `captchaToken`, and the relay verifies it before calling Supabase. Keep Supabase's own **Attack Protection → CAPTCHA protection** off, since a token can be used only once. Without `TURNSTILE_SECRET` the relay refuses sign-ins unless `ALLOW_NO_CAPTCHA=1` (development only).
3. **Authentication → Sign In / Providers → Allow anonymous sign-ins:** turn this on, after CAPTCHA, only if you offer guest chat. Anonymous sign-in is the easiest way to abuse the project: throwaway accounts can evade blocks and, three at a time, mute other players.
4. **Authentication → Attack Protection → Prevent use of leaked passwords:** on. Set a minimum password length and complexity.
5. **Authentication → Rate Limits:** review the limits for sign-ups and sign-ins, token refreshes, email sends and **anonymous sign-ins** (per IP address per hour). Lower the anonymous limit well below the default, for example to a handful per hour, since each tab reuses one guest.
6. **Authentication → URL Configuration:** set **Site URL** to the public domain and list only your own domains under **Redirect URLs**.
7. **Project Settings → Data API:** expose `public` (and `graphql_public` if you use it). Never expose `village_private`.
8. **Database → Extensions:** enable `pg_cron` so idle guests are purged daily.
9. Apply the new migrations with `supabase db push` from a linked checkout, or paste [20261213235000_village_commons_moderation.sql](migrations/20261213235000_village_commons_moderation.sql) [20261214000000_village_towns.sql](migrations/20261214000000_village_towns.sql) and then [20261226235737_village_online.sql](migrations/20261226235737_village_online.sql) into the SQL editor. Apply each once, in order, after the first migration.
10. Give the publishable key only to the relay. The secret and service-role keys stay on the dashboard. If an earlier build shipped the publishable key to browsers, rotate it.
11. The relay also rate-limits by client IP (auth 10 and RPC 240 per minute); the per-account limits below still apply.

## Test the database locally

Run `node --test test/db-village.test.mjs` from the repository root as a non-root user with PostgreSQL 17 installed. Set `SWARM_PG_BIN` to the directory containing `initdb` and `postgres` if installed elsewhere. The test skips when binaries are unavailable.

The first test applies every migration in order to a disposable single-user database with six mock users. It checks access permissions, `search_path` and helper grants, input validation, visits, visibility, chat, timeouts, cleanup, the commons, kicks and bans, guests, matching, shared towns, blocks and mutes, cleanup, guest purging and every rate limit, without a network listener. A helper moves every stored timestamp back to simulate time passing.

The second test starts a temporary server to race real sessions and confirm a waiting player is never paired twice, and that calls aimed at another player's row fail fast instead of waiting on its lock. The server listens only on `127.0.0.1`, on a random port, behind a random password. It needs `psql` and `pg_ctl` and is removed afterwards. Neither test connects to an existing database.
