# Multiplayer database

Swarm Village uses Supabase Auth for email and password accounts. The browser calls seven Postgres functions through the Supabase Data API. Presence, movement and chat use polling. Realtime publications and Docker are unnecessary for a hosted game.

## Connect a Supabase Cloud project

1. Enable email sign-in in the project's Auth settings. If confirmation is enabled, players must confirm their address before signing in.
2. Apply [the multiplayer migration](migrations/20261213224500_village_multiplayer.sql) once in the project's SQL editor, or deploy the migrations using the Supabase CLI. Keep `public` exposed in the Data API and `village_private` unexposed.
3. Set `SWARM_SUPABASE_URL` to the project's HTTPS origin and `SWARM_SUPABASE_PUBLISHABLE_KEY` to its `sb_publishable_…` key. The local server also accepts a JSON object with `url` and `key` in the ignored file `supabase/.temp/village-client.json` when both variables are unset.
4. Restart Swarm Village. Players on different computers must use the same Supabase project to find each other.

The server gives these two settings to browsers. Never supply a secret key, service role key or database password here. Local single-player activity remains available without a project.

## What other players can see

Each player has one profile and one current island across all tabs. A private island stays off the map. Visiting another island reveals the player's ID, display name, avatar and location to players in that room. Opening an island also shares the optional project title, description, HTTPS link and up to 16 buildings with signed-in players. Each building contains just a guild type and integer progress percentage. Avoid private information in profile fields, links and chat.

The database derives identity from `auth.uid()`. Tables in `village_private` have row-level security enabled and no direct client access. Only the `authenticated` role receives permission to call the public multiplayer functions.

| Function | Behavior |
| --- | --- |
| `village_me()` | Read your own profile, or receive `null` before the first save. |
| `village_save(…)` | Save your profile and explicitly open or close the island. Closing sends visitors home and deletes room messages. |
| `village_build(p_buildings)` | Update only the buildings of your currently open island. |
| `village_list()` | Discover up to 100 other online open islands and their visitor counts. |
| `village_sync(p_island, p_x, p_y)` | Move and refresh presence. Return the current island, your own hosting status, up to 100 players and recent messages. An unavailable destination falls back to home. |
| `village_say(p_island, p_body)` | Send one line of up to 240 characters in your current open room. The database allows one message per second per account. |
| `village_leave()` | Remove your presence and close your island. |

Hosts can travel while keeping their islands open. A heartbeat expires after 30 seconds. A disconnected island disappears from discovery and needs fresh consent to reopen after expiry. An expired presence row can remain in the database until the next visit or explicit departure.

Players see at most 50 messages posted during their current visit and within the last ten minutes. Later sends clear expired messages across rooms. On an idle server, older messages may remain stored until another send or a room closure. Deleting a Supabase Auth user cascades to their profile, presence and messages.

## Test the database locally

Run `node --test test/db-village.test.mjs` from the repository root as a non-root user with PostgreSQL 17 installed. Set `SWARM_PG_BIN` to the directory containing `initdb` and `postgres` if installed elsewhere. The test skips when binaries are unavailable.

The test creates a disposable single-user database with three mock users. It checks access permissions, input validation, visits, visibility, chat, timeouts and cleanup without opening a network listener or connecting to an existing database.
