# Swarm Village

Watch your Claude Code agents work as a living isometric fantasy village.

The main Claude Code session is the citadel at the centre. Each subagent it starts walks out as a hero, raises a guild hall on its own plot, and shows what it is doing as it works. Hover or click a hero to see its task, its full instructions, its live tool calls and its result. You can also **whisper** to a running agent: your note reaches that agent the next time it uses a tool.

Your agents and the hook server run on your computer. Optional **Harbor** multiplayer lets you visit other builders, share a project and talk on their islands. Your island starts private.

## Quick start

Use Node.js 22 or later for this checkout. Run `npm ci` and `npm start` to open the current build. Claude Code is needed only for real agent events. To connect it to this build, run `node scripts/swarm-village.mjs install-hooks`.

Install it as a Claude Code plugin. You need Node.js on your PATH.

```sh
claude plugin marketplace add Abdulsz/swarm-village
claude plugin install swarm-village@swarm-village
```

Inside a session, `/plugin marketplace add Abdulsz/swarm-village` followed by `/plugin install swarm-village@swarm-village` does the same. `npx swarm-village install` runs both commands for you and removes hooks left by an older `install-hooks`.

Start a new Claude Code session. The plugin starts the village in the background and opens it in your browser the first time. Afterwards it lives at <http://127.0.0.1:4747>. Give the session work that uses subagents and the heroes will appear.

Without the plugin system, `npx swarm-village install-hooks` writes the same hooks to `~/.claude/settings.json`, and `npx swarm-village start` starts the village.

Organisations that restrict hook URLs with `allowedHttpHookUrls` need to allow `http://127.0.0.1:4747/*`.

To try it without Claude Code, run `npx swarm-village simulate 12 --loop` in a second terminal while the village is running.

## Exploring the island

- Choose **Coast** (the waves) to follow the lake over the waterfall and watch the dolphins jump. **Village** (the castle) returns to the fountain. Drag to pan, use the wheel or **+** and **−** to zoom, or use the four corners to fit the island.
- Select **Day** or **Night** at the bottom left. At night, windows and street lamps light up and fireflies appear in clear weather.
- Open the weather menu beside the moon to choose **Auto**, **Clear** or **Rain**. Auto starts clear, waits a random 1–3 minutes, then rains for 20–40 seconds and repeats. The menu shows the time until the next change.

Light and weather preferences stay in this browser. The moving water, dolphin jumps and rain run locally without an API key. The system's reduced motion preference disables the jumps and holds the water and rain effects still.

## Sail with other builders

1. Connect this checkout to a [Supabase Cloud project](supabase/README.md). Each player runs their own copy with the same project URL and publishable key. Keep the local hook server bound to loopback.
2. Choose **Harbor** (the sailboat) or click the boat by the docks. Create an account, confirm the email if prompted, then sign in and pick a name and hero. You can visit other players while keeping your island private.
3. In **My island**, choose **Open my island to signed-in players** to appear on the chart. Optionally add a title, short description and HTTPS showcase link. Other players can see these details while you are hosting.
4. To share progress, separately enable **Show live guild construction** for the selected session. Visitors see up to 16 guilds in three visual stages (starting, working and finished). Agent instructions, tool output, code, results, identities and filesystem paths stay local. Switching sessions clears the shared scene until you return or select a new session to share.
5. In **Explore**, select an island on the chart or in the full list. Click a path to walk and a guild hall or citadel to see the project. Open **Chat** to talk or wave. Expand the list of travelers to mute someone on this device. Check the destination before opening a player-provided showcase.
6. Your local agents keep working while you travel. Select **Return home** to go back. **Close island** ends hosting and sends visitors home. Closing just the Harbor panel keeps you online. Use **Sign out** to leave multiplayer.

The client checks for activity about every two seconds. Discovery refreshes every ten seconds while open. A disconnected host expires after 30 seconds. Use one active tab per account. Multiplayer works without anyone exposing their local server to the internet.

## Public web version

The public harbor is a static copy of the village that anyone can open from a link to chat with other builders, for example while their subagents run. It talks only to your Supabase project. Agent activity stays on each builder's computer: the public site has no hook server, never opens a WebSocket, never calls `/api/*`, and its Content Security Policy only allows connections to the Supabase origin (no `ws:` and no `localhost`). Visitors see the island, the harbor and chat; the roster, sessions, agent stats and live guild construction are hidden.

### Build

```sh
SWARM_SUPABASE_URL=https://<project-ref>.supabase.co \
SWARM_SUPABASE_PUBLISHABLE_KEY=sb_publishable_... \
npm run build:web
```

This writes `dist-web/` (static files, `/vendor/pixi.mjs`, `/vendor/supabase.js`, `/config.json` and a `_headers` file) and updates `vercel.json` in the repository root. Without the variables the build reads `supabase/.temp/village-client.json`. It fails if the settings are missing or invalid, and refuses anything except a `sb_publishable_…` key. `config.json` contains only `mode`, `url`, `key` and, if set, `captchaSiteKey`.

| Variable | Purpose |
| --- | --- |
| `SWARM_SUPABASE_URL` | Project origin, `https://<project-ref>.supabase.co` |
| `SWARM_SUPABASE_PUBLISHABLE_KEY` | The project's publishable browser key |
| `SWARM_CAPTCHA_SITE_KEY` | Optional Cloudflare Turnstile site key. Adds the widget to guest chat, sign-in and sign-up, and allows `challenges.cloudflare.com` in the policy |

The security headers are the same everywhere: a strict CSP (`'unsafe-eval'` is kept only because PixiJS compiles shader code at runtime), HSTS, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, a `Permissions-Policy` that denies camera, microphone and geolocation, and `Cross-Origin-Opener-Policy: same-origin`.

### Deploy

The site must be served from the root of its domain.

- **Vercel:** import the repository. `vercel.json` sets the build command, the `dist-web` output and the headers. Set the variables above in the project settings. Vercel reads `vercel.json` before building, so run `npm run build:web` locally with the same settings and commit `vercel.json` whenever the Supabase project or captcha key changes; a build on Vercel with a stale `vercel.json` fails instead of serving the wrong policy.
- **Netlify / Cloudflare Pages:** build command `npm run build:web`, publish directory `dist-web`, and the same variables. Both apply `dist-web/_headers`.

### Supabase dashboard

1. **Authentication → URL Configuration:** set **Site URL** to the public domain (`https://harbor.example.com`) and add it to **Redirect URLs**, so confirmation emails return to the public site.
2. **Authentication → Providers → Email:** keep **Confirm email** on.
3. **Authentication → Attack Protection:** enable **CAPTCHA protection** with Cloudflare Turnstile, using the secret key of the same Turnstile widget whose site key is in `SWARM_CAPTCHA_SITE_KEY`. Add your public domain to the widget's hostnames. Once CAPTCHA is required, local villages need the key too: set `SWARM_CAPTCHA_SITE_KEY` for the local server and add `localhost` and `127.0.0.1` to the widget's hostnames.
4. Allow anonymous sign-ins if you want guest chat without an account.

### Invite links

While your island is open, **Copy invite link** in the harbor copies `https://<public site>/#visit=<island id>`. The island id is in the URL fragment, so it is never sent to a server. Opening the link loads the public harbor, and after signing in or joining as a guest you sail to that island. In the local village the button appears only when `SWARM_PUBLIC_URL` is set to the public site's `https://` address.

## Commands

| Command | What it does |
| --- | --- |
| `install` | Installs the Claude Code plugin from the `Abdulsz/swarm-village` marketplace (or `--marketplace <repo or path>`), then removes older settings-file hooks unless you pass `--keep-hooks`. Falls back to `install-hooks` when the `claude` CLI is missing. |
| `install-hooks` | Adds the hooks to your user settings (`~/.claude/settings.json`). Use `--project` to write `./.claude/settings.json` instead, `--port N` to change the port and `--dry-run` to preview the change. Your settings file is backed up first, and an existing install is replaced, never duplicated. |
| `uninstall-hooks` | Removes only the hook entries Swarm Village added and leaves everything else as it was. |
| `start` | Starts the server on `127.0.0.1:4747` and opens the village. Add `--detach` to run it in the background, `--no-open` to skip the browser, or `--if-not-running` to do nothing if a village is already up. |
| `stop` | Stops a background village. |
| `status` | Shows whether the server is running and where hooks are installed. |
| `simulate [N]` | Sends fake agent traffic. Add `--loop` to keep it going. |

## How it works

Claude Code [hooks](https://code.claude.com/docs/en/hooks) of type `http` send each session, tool and subagent event to the local server. The server keeps a live model of the swarm and streams it to the browser over a WebSocket, where PixiJS renders the village.

- **When the village is off:** the hook connection is refused immediately and Claude Code carries on normally. Each hook also has a 2-second timeout.
- **Whispers:** the server returns a whisper in the reply to the agent's next `PreToolUse` hook as `additionalContext`. The note is labelled as a message from you sent through the dashboard.

## Security and privacy

- The server listens on `127.0.0.1` only.
- It rejects requests from other websites by checking `Origin`, `Sec-Fetch-Site` and `Host`. A page you visit cannot read your agents' prompts or whisper into them, and DNS rebinding is blocked.
- Agent data is kept in memory only. The server stores hero choices in `~/.swarm-village/prefs.json`. Set `SWARM_VILLAGE_HOME` to use another folder. The browser saves only the light and weather modes in local storage.
- Opening Harbor can restore a Supabase session from this tab. Multiplayer sends your sign-in information to the configured project. A visit shares your player ID, name, hero and map position with others on that island. Display names are not unique.
- Island chat is visible to everyone currently in the room. Never paste credentials or private work. Read [what the server retains](supabase/README.md) before sharing.
- Multiplayer uses a publishable browser key. Server-only keys are rejected. The game loads fonts from Google Fonts.
- No telemetry.
- Whispers inject text into your agents' context, so treat the village like any other tool that can steer your agents.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `SWARM_VILLAGE_PORT` | `4747` | Server port (the same as `--port`) |
| `SWARM_VILLAGE_HOME` | `~/.swarm-village` | Where prefs, logs and pid files go |
| `SWARM_SUPABASE_URL` | unset | Optional project URL, such as `https://<project-ref>.supabase.co` |
| `SWARM_SUPABASE_PUBLISHABLE_KEY` | unset | Public browser key for the same project |
| `SWARM_PUBLIC_URL` | unset | `https://` address of your public harbor, used for invite links |
| `SWARM_CAPTCHA_SITE_KEY` | unset | Cloudflare Turnstile site key, if the Supabase project requires CAPTCHA |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Where `install-hooks` finds your user settings |

## Uninstall

```sh
claude plugin uninstall swarm-village@swarm-village   # plugin install
npx swarm-village uninstall-hooks                     # settings-file install
```

## Licence

The code is MIT. The artwork in `public/assets/` is AI-generated and released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), so you can reuse it freely (see [ASSETS.md](ASSETS.md)).
