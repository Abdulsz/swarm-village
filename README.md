# Swarm Village

Watch your Claude Code agents work as a living isometric fantasy village.

The main Claude Code session is the citadel at the centre. Each subagent it starts walks out as a hero, raises a guild hall on its own plot, and shows what it is doing as it works. Hover or click a hero to see its task, its full instructions, its live tool calls and its result. You can also **whisper** to a running agent: your note reaches that agent the next time it uses a tool.

Your agents and the hook server run on your computer. While they work, **Harbor** lets you chat with other builders: a shared lobby, plus 1:1 chats you can skip to meet someone new.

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

## Other coding agents

Swarm Village shows **Codex CLI** sessions, tool use and subagents. Whispers are not delivered to Codex agents.

1. Run `npx swarm-village install --agent codex`. It writes to `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`).
2. In Codex, run `/hooks` and review and trust the Swarm Village hooks once. In the desktop app, use **Settings > Hooks**. Repeat this step if the hooks change, including after a port change or a package move.
3. Start a new Codex session and open <http://127.0.0.1:4747>. The session starts the village in the background unless you set `SWARM_VILLAGE_NO_START=1`.

Run `npx swarm-village uninstall --agent codex` to remove only the Swarm Village hooks.

Support for GitHub Copilot CLI, Gemini CLI and Cursor/Grok Build is planned.

## Exploring the island

- Choose **Coast** (the waves) to follow the lake over the waterfall and watch the dolphins jump. **Village** (the castle) returns to the fountain. Drag to pan, use the wheel or **+** and **−** to zoom, or use the four corners to fit the island.
- Select **Day** or **Night** at the bottom left. At night, windows and street lamps light up and fireflies appear in clear weather.
- Open the weather menu beside the moon to choose **Auto**, **Clear** or **Rain**. Auto starts clear, waits a random 1–3 minutes, then rains for 20–40 seconds and repeats. The menu shows the time until the next change.

Light and weather preferences stay in this browser. The moving water, dolphin jumps and rain run locally without an API key. The system's reduced motion preference disables the jumps and holds the water and rain effects still.

## Chat with other builders

Open **Harbor** (the sailboat) while your agents work. Choose a display name if you like, then **Chat with builders**. There is no account to create: you join as a guest after a quick human check.

- **Harbor Commons** is one shared lobby for everyone who is online.
- **1:1** pairs you with another builder. **Skip** ends that chat and pairs you with someone new straight away; you won't be paired with the same builder again right away.
- **View town** shows another builder's guild buildings and how busy their agents are, nothing more. Turn off **Share my town** if you'd rather not show yours.
- **Block** keeps a builder from being paired with you again. **Appear offline** takes you out of chat until you come back.

Only your display name, hero and (if shared) guild buildings and progress leave your computer. Prompts, code, tool output, file paths and agent logs stay local. Every install joins the same harbor through its relay with nothing to set up; set `SWARM_RELAY_URL` to your own relay's `https://` origin to run a separate harbor (see [relay/](relay/CONTRACT.md)), or to `off` to play solo. No Supabase URL or key reaches your browser, and your local server stays bound to loopback.

Messages disappear after ten minutes. Chat checks for activity about every two seconds while a conversation is on screen and slows down or stops when you are idle or the tab is hidden.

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
- Opening Harbor can restore a multiplayer session (kept for this tab in `sessionStorage`, or shared by all tabs in `localStorage` for a guest). Sign-in information goes to the relay, which passes it to the Supabase project. A visit shares your player ID, name, hero and map position with others on that island. Display names are not unique.
- Commons chat is visible to everyone online; 1:1 chat only to your partner. Never paste credentials or private work. Read [what the server retains](supabase/README.md) before sharing.
- No Supabase key reaches any browser. The local page's Content Security Policy allows connections only to the local server itself; its `/relay` proxy accepts same-origin JSON posts of at most 8 KiB to a fixed list of endpoints, and forwards only the body and the `content-type` and `authorization` headers, never cookies or agent data. The game loads fonts from Google Fonts.
- No telemetry.
- Whispers inject text into your agents' context, so treat the village like any other tool that can steer your agents.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `SWARM_VILLAGE_PORT` | `4747` | Server port (the same as `--port`) |
| `SWARM_VILLAGE_HOME` | `~/.swarm-village` | Where prefs, logs and pid files go |
| `SWARM_RELAY_URL` | the shared relay (`off` disables multiplayer) | Multiplayer relay origin, `https://` only (`http://127.0.0.1:<port>` is accepted for a relay on this machine). `SWARM_SUPABASE_URL` and `SWARM_SUPABASE_PUBLISHABLE_KEY` are no longer used; the server prints a notice if they are set |
| `SWARM_CAPTCHA_SITE_KEY` | unset | Cloudflare Turnstile site key, if the relay requires CAPTCHA |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Where `install-hooks` finds your user settings |

## Uninstall

```sh
claude plugin uninstall swarm-village@swarm-village   # plugin install
npx swarm-village uninstall-hooks                     # settings-file install
```

## Licence

The code is MIT. The artwork in `public/assets/` is AI-generated and released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), so you can reuse it freely (see [ASSETS.md](ASSETS.md)).
