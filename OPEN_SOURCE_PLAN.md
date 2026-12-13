# Swarm Village: Open-Source Plan

*Status: proposal, December 2026. This is based on a read-only review of `server/server.mjs`, `public/`, `tools/` and `hooks.settings.json`. Claims about other tools cite their docs as of this month, and those docs change often.*

## TL;DR

1. Ship it as **one npm package with a CLI** (`npx swarm-village`). The CLI has `start`, `install-hooks` and `uninstall-hooks` subcommands. Also ship a **Claude Code plugin** that bundles the hooks and lazy-starts the server.
2. Put a **versioned, vendor-neutral event schema** (`/v1/events`) at the core. Today's Claude Code handler becomes the first adapter. Codex CLI and Cursor are close enough to Claude Code that adapters for them are cheap.
3. **Fix the security holes before any public release.** Right now any web page the user visits can whisper prompts into running agents and read every agent prompt over the WebSocket.
4. Split the art pipeline (fal.ai, sharp) out of the runtime package. Publish the code under **MIT**. Publish the bundled art under a separate asset license, after checking the model terms.
5. Roadmap: v0.1 (Claude Code, secure, one command) in about 2 weeks part-time, and v1.0 (stable schema, 4+ adapters, theme packs) in about 3 months.

---

## 1. Distribution

### 1.1 npm package + CLI

| Command | What it does |
|---|---|
| `npx swarm-village` / `swarm-village start` | Starts the server on `127.0.0.1:4747` and opens the browser. Flags: `--port`, `--no-open`, `--detach`, `--if-not-running` |
| `swarm-village install-hooks [--project\|--user] [--port N]` | Merges the hook entries into `.claude/settings.json` (project) or `~/.claude/settings.json` (user) |
| `swarm-village uninstall-hooks` | Removes only the entries it added |
| `swarm-village status` / `stop` | Checks the PID file and pings `/healthz` |
| `swarm-village emit --source codex` | Stdin-to-HTTP shim for agents that only support `command` hooks (see §2) |
| `swarm-village simulate` | Today's `tools/simulate.mjs`, for demos and screenshots |

**Safe merge rules for `install-hooks`:**
- Parse the existing JSON. If it doesn't parse, refuse and print the path; never overwrite a file it couldn't read.
- Write a timestamped backup (`settings.json.swarm-village.bak`).
- Tag each added handler so it can be found again later. A recognisable URL works (`http://127.0.0.1:<port>/hook?src=swarm-village`). Removal then deletes only those handlers and prunes matcher groups that end up empty.
- Make it idempotent: a second install is a no-op, and changing the port updates the entries in place.
- Write atomically: write a temp file, then rename it.
- Show a diff and ask for confirmation, unless `--yes` is passed.

**Package hygiene:** `@fal-ai/client` and `sharp` are runtime `dependencies` today. Move them to `devDependencies`, or to a separate `tools/art` workspace, so users don't install a native image library. Exclude `art/` (136 MB of raw renders) from the npm package with a `files` whitelist (`server/`, `public/`, `bin/`). The shipped assets are about 5 MB. `ws` and `pixi.js` stay. Keep serving Pixi from the package, not a CDN, so it works offline.

### 1.2 Claude Code plugin

Claude Code plugins can bundle hooks in `hooks/hooks.json`, with an optional `.claude-plugin/plugin.json` manifest. Hook commands receive `${CLAUDE_PLUGIN_ROOT}`, and the plugin gets a persistent `${CLAUDE_PLUGIN_DATA}` directory ([plugins reference](https://code.claude.com/docs/en/plugins-reference)). The plan:

- `hooks/hooks.json` declares the same `http` hooks as `hooks.settings.json`, plus a **`SessionStart` command hook** that runs `node "${CLAUDE_PLUGIN_ROOT}/bin/swarm-village.mjs" start --detach --if-not-running`. This is the lazy start: the first session boots the server, and later sessions find it already running.
- Put state such as `prefs.json` in `${CLAUDE_PLUGIN_DATA}`, not in the plugin root, because the root changes on every update.
- **Port caveat:** `${user_config.KEY}` substitution is documented for MCP/LSP config, exec-form hook `args` and skill content, but *not* for HTTP hook URLs ([same page](https://code.claude.com/docs/en/plugins-reference#reference-a-saved-value)). Fix the default port at 4747 in the plugin. Users who need a different port can run `install-hooks --port`, or use command-form hooks through the `emit` shim, which can read `CLAUDE_PLUGIN_OPTION_PORT`.
- Plugin names may not start with `claude-` or `anthropic-`, so `swarm-village` is fine. Validate the plugin in CI with `claude plugin validate --strict`.
- Publish it through a marketplace defined in the GitHub repo (`.claude-plugin/marketplace.json`).

### 1.3 When the server is down

Claude Code treats HTTP hook connection failures and non-2xx responses as **non-blocking** errors, so the agent carries on ([hooks reference: HTTP response handling](https://code.claude.com/docs/en/hooks)). Two things still cost the user time:
- **Timeouts.** The default hook timeout is long (600 s). Keep `"timeout": 2` or lower in every entry, and make the server answer `/hook` synchronously in under 50 ms. Never do slow I/O on the hook path. `finalReport()` currently reads transcript files synchronously; move that work off the response path.
- **Windows connect latency.** On Windows, connecting to a closed localhost port can take about 1–2 s because the TCP stack retries, instead of failing instantly. Measure this. If it holds, the `emit` shim should cache "server down" in a temp file for about 30 s, or the SessionStart lazy start should make sure the server is up.

Do **not** set `onFailure: "block"`. A dashboard must never be able to stop an agent.

---

## 2. Multi-agent support

### 2.1 Vendor-neutral event schema (v1)

`POST /v1/events` takes an envelope that every adapter maps to:

```jsonc
{
  "v": 1, "source": "claude-code", "ts": 1765600000000,
  "kind": "tool.start",            // session.start|session.end|agent.start|agent.end|tool.start|tool.end|turn.end|log
  "session": { "id": "…", "cwd": "…" },
  "agent":   { "id": "…", "parentId": null, "type": "Explore", "label": "Map the auth module" },
  "tool":    { "callId": "…", "name": "Read", "category": "read", "summary": "auth.ts", "input": { /* redacted, optional */ } },
  "status":  "ok|error|running", "error": null, "result": null
}
```

The response may carry **pending whispers**: `{ "deliver": [{ "id": "w1", "text": "…" }] }`. Each adapter maps them to its native injection field and confirms delivery with `POST /v1/whispers/ack` (or implicitly, on the next event). The server publishes a JSON Schema (`/v1/schema.json`). Theme-neutral categories (`read`, `write`, `exec`, `web`, `spawn`, `mcp`, `other`) replace today's `scout`/`forge`/`brew`; the theme maps categories to visuals.

The current Claude Code handler moves behind `adapters/claude-code.mjs`, and `/hook` stays as an alias so existing installs keep working.

### 2.2 Adapter matrix

| Agent | Mechanism that exists today | Observe | Whisper (inject context) | Effort |
|---|---|---|---|---|
| **Claude Code** | `http` hooks: PreToolUse, PostToolUse, SubagentStart/Stop… ([hooks](https://code.claude.com/docs/en/hooks)) | Full | **Yes.** PreToolUse `hookSpecificOutput.additionalContext`; SubagentStart also accepts `additionalContext` | Done |
| **OpenAI Codex (CLI + app)** | Hooks in `~/.codex/hooks.json` / `config.toml`. Event names mirror Claude Code, including SubagentStart/Stop; handlers are `command` and `mcp_tool`, no HTTP ([Codex hooks](https://learn.chatgpt.com/docs/hooks)) | Full | **Yes.** PreToolUse and PostToolUse accept `additionalContext` (same source) | S: the `emit` shim plus field mapping |
| **Cursor** | `.cursor/hooks.json` with `preToolUse`, `postToolUse`, `subagentStart/Stop`… command handlers only ([Cursor hooks](https://cursor.com/docs/agent/hooks); the URL currently redirects to a rebranded host) | Full | **Partial.** `postToolUse.additional_context` (after the tool, not before); `stop.followup_message` sends a new user turn | S–M |
| **Gemini CLI** | `settings.json` hooks: BeforeTool, AfterTool, BeforeAgent, SessionStart…; `command` only ([reference](https://geminicli.com/docs/hooks/reference/)) | Good (no subagent events) | **Partial.** `AfterTool` and `BeforeAgent` honour `additionalContext`; BeforeTool does not | S–M |
| **Cline** | Plugin hooks inside the Cline SDK: `beforeTool`, `afterTool`, `beforeRun`… in a TS `AgentPlugin` ([SDK plugins](https://docs.cline.bot/sdk/plugins.md)) | Good | **Yes, via a plugin.** `beforeTool`/`afterTool` return `appendContext` | M: ship an npm Cline plugin |
| **Roo Code** | No shipped hooks found. A Claude-Code-compatible `.roo/hooks.json` is only a draft PR ([PR #11505](https://github.com/RooCodeInc/Roo-Code/pull/11505)) | None today | No | Revisit; Claude Code adapter could be reused if it lands |
| **Aider** | No hook API. Only `--notifications-command` at end of turn ([docs](https://aider.chat/docs/usage/notifications.html)) | Turn-level only (or tail `.aider.chat.history.md`) | **No** (be honest in docs) | S, low value |
| **OpenAI Agents SDK** | `RunHooks`/`AgentHooks` (`on_tool_start`…) and custom `TracingProcessor` ([lifecycle](https://openai.github.io/openai-agents-python/ref/lifecycle/), [tracing](https://openai.github.io/openai-agents-python/ref/tracing/processor_interface/)) | Full (local tools only; hosted tools aren't covered by RunHooks) | **Opt-in, app-level.** The app's dynamic `instructions` callable can pull whispers from our client; no generic injection | M: Python package |
| **LangGraph** | Tool lifecycle events via streaming / `astream_events` ([streaming](https://docs.langchain.com/oss/python/langgraph/streaming)) | Good | App-level only (write whispers into graph state) | M |
| **CrewAI** | `BaseEventListener` on the event bus; tool-event names differ between versions ([event listeners](https://docs.crewai.com/en/concepts/event-listener)) | Good | No generic path | M |
| **Anything else** | Tiny JS and Python clients: `village.toolStart(...)`, `village.pollWhispers(agentId)` | Whatever the user emits | Whatever the user wires in | S |

### 2.3 OpenTelemetry / OTLP as a generic path

This is worth adding as a **second ingestion path, observe-only**:
- Claude Code exports OTel logs/metrics and beta traces (`claude_code.tool` spans). Tool inputs are redacted unless `OTEL_LOG_TOOL_DETAILS=1` ([monitoring](https://code.claude.com/docs/en/monitoring-usage)). Gemini CLI exports `gemini_cli.tool_call` with `function_args` to any OTLP endpoint ([telemetry](https://geminicli.com/docs/cli/telemetry/)). The GenAI semantic conventions define `invoke_agent` and `execute_tool` spans, but they are still in *Development* status ([OTel GenAI agent spans](https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-agent-spans/)).
- Implement **OTLP/HTTP JSON** only (`POST /v1/traces`, `/v1/logs` on the same port) and skip gRPC at first. Map spans to `tool.*` and `agent.*` events by trace and parent span.
- Limits: OTLP is one-way, so it **can't carry whispers**. Batching adds delay of seconds. Attribute names drift between vendors. Position it as "see any OTel-instrumented agent; use hooks for interaction."

---

## 3. Security & privacy (must land in v0.1)

Current findings in `server/server.mjs`:

| # | Issue | Impact | Fix |
|---|---|---|---|
| 1 | `/api/whisper` parses any body as JSON, whatever its `Content-Type`, and checks no Origin | **Any website** can send a `text/plain` POST without a CORS preflight and **inject instructions into the user's running agents** (prompt injection via CSRF) | Require `Content-Type: application/json` (this forces a preflight) **and** an exact `Origin`/`Host` allow-list (`http://127.0.0.1:<port>`, `http://localhost:<port>`) **and** a per-launch CSRF token embedded in `index.html` |
| 2 | `/ws` accepts any Origin | Cross-site WebSocket hijacking: any page can read every agent prompt, task and result | Check `Origin` in `verifyClient`, and require the session token as the first message or in a query param |
| 3 | No `Host` header check | DNS rebinding can read `/api/state` | Reject requests whose `Host` isn't a loopback name with the configured port |
| 4 | `/hook` is unauthenticated, and `agent_transcript_path` from the payload is read off disk | Web pages can forge events; the server reads files at attacker-chosen paths (the content is filtered, but this is unnecessary exposure) | Reject requests with an `Origin` header on `/hook` (agents don't send one); only read transcripts under `~/.claude/`; optional `Authorization: Bearer $SWARM_VILLAGE_TOKEN` header, which HTTP hooks support through `headers` + `allowedEnvVars` |
| 5 | Static path check uses `startsWith(PUBLIC)` | A sibling such as `public-x/` would pass | Compare with `PUBLIC + path.sep` |

**Policies:**
- Bind to `127.0.0.1` only, and show a loud warning if `--host 0.0.0.0` is passed (require `--token` then).
- **No telemetry, no network calls at runtime.** State this in the README and enforce it with a CI test that runs the server under a network-deny check.
- **Redaction** before anything reaches the browser: mask common secret patterns (AWS keys, `ghp_`, `sk-`, JWTs, `password=`, `Authorization:` headers, `.env` values) in Bash command summaries and error text. Store `summary`, not raw `tool_input`, by default; raw input is opt-in (`--verbose-inputs`).
- **On disk:** only `prefs.json` (avatar choices) goes in the data directory (`~/.swarm-village/` or `${CLAUDE_PLUGIN_DATA}`). Agent state stays in memory and is gone on restart. If a replay/history feature arrives later, make it opt-in with a retention limit.
- Whisper text is tagged in the injected context as coming from the user via the dashboard (this is already done). Also cap length and rate, and log each whisper in the agent's log so there's an audit trail.
- Add `SECURITY.md` with a private disclosure address.

---

## 4. Assets & licensing

- **Code: MIT.** It's the simplest choice and matches the ecosystem. Apache-2.0 is the alternative if patent language matters to the owner.
- **Art provenance.** The assets were generated with `fal-ai/nano-banana-pro` (`tools/art.mjs`) and background-removed with BiRefNet. fal's terms say it makes no promise that output is original and that use is at the customer's risk, and that commercial rights depend on each model's licence label ([fal ToS](https://fal.ai/terms), [fal legal](https://fal.ai/legal)). The underlying model is Google's, so Google's generative-AI terms also apply; the owner must check both. **Action:** record the model, date and prompt for every sheet (the prompts already live in `tools/art-spec.mjs`, which is good provenance) in `ASSETS.md`.
- **Copyrightability.** The US Copyright Office's position is that purely AI-generated material isn't copyrightable; only human contributions are protected ([USCO Part 2, Jan 2025](https://www.copyright.gov/newsnet/2025/1060.html)). The practical effect is that the owner may not be able to enforce an asset licence. Release the art under **CC0 or CC-BY-4.0 "to the extent any rights exist"** and say plainly that it's AI-generated. This also makes community remixing simple.
- **Keep the theme original.** The prompts name no existing game (checked: no franchise or studio names in `tools/` or `public/`). Hero classes are generic archetypes. Keep it that way: add a CONTRIBUTING rule that prompts and names may not reference existing games, studios or characters, and review new skins for look-alike trade dress. The style line "high-budget mobile strategy game" is generic, but avoid recognisable building silhouettes and UI chrome from well-known titles.
- **Theme packs.** Turn the current `public/assets/manifest.json` (`group → id → {src,w,h}`) into a documented format:
  ```jsonc
  { "id": "cozy-village", "name": "…", "version": "1.0.0", "license": "CC-BY-4.0", "author": "…",
    "tile": { "w": 64, "h": 32 },
    "heroes":   { "<heroId>": { "src": "heroes/x.webp", "anchor": [0.5, 0.95], "scale": 1 } },
    "buildings": { … }, "terrain": { … }, "icons": { "read": "…", "write": "…", "exec": "…" },
    "categoryMap": { "read": "scout", "write": "forge" },   // theme flavour text lives here, not in the server
    "names": ["Aldric", "…"] }
  ```
  Load packs from `~/.swarm-village/themes/*` or as npm packages (`swarm-village-theme-*`). Validate them with a JSON Schema in CI. Move hero names, class lists and verbs (currently hard-coded in `server.mjs` and `public/js/config.js`) into the theme, so a sci-fi or office skin doesn't need code changes.

---

## 5. Repo, docs, CI, release

### 5.1 Structure

```
bin/swarm-village.mjs          CLI (start, install-hooks, emit, …)
server/  core/ (state, schema, redact)  adapters/ (claude-code, codex, cursor, gemini, otlp)  http.mjs  ws.mjs
public/                        renderer (theme-agnostic) + themes/default/
clients/js/  clients/python/   tiny emitters (publish as swarm-village-client)
integrations/claude-plugin/    .claude-plugin/plugin.json, hooks/hooks.json
integrations/cline-plugin/
tools/art/                     dev-only art pipeline (own package.json)
schema/event.v1.json  schema/theme.v1.json
docs/  test/  examples/
```

### 5.2 Docs
- **README:** a 10-second GIF (record from `swarm-village simulate`), a one-line install, the "Which agents are supported" matrix (§2.2, including the honest "whisper: no" cells), privacy statement, FAQ.
- `docs/quickstart.md`: Claude Code via npx, via the plugin, and uninstall.
- `docs/architecture.md`: event flow diagram, whisper lifecycle, the state model.
- `docs/adapters.md`: schema reference, how to write an adapter, conformance tests.
- `docs/themes.md`, `ASSETS.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`.

### 5.3 Tests & CI (GitHub Actions; matrix: ubuntu, macOS, windows × Node 20/22)
- Unit tests (`node:test`): adapter mapping driven by recorded fixtures of real hook payloads per agent; redaction; settings merge and unmerge (round-trip leaves the file byte-identical; malformed JSON gets refused).
- Security tests: cross-origin whisper → 403, `text/plain` → 415, bad Host → 421, WS with a foreign Origin is rejected.
- End-to-end: start the server, replay the simulator, and run a Playwright smoke test (canvas renders, hero appears, whisper round-trips into the hook response).
- `claude plugin validate --strict`, JSON Schema validation of themes, `npm pack` size budget (< 8 MB).

### 5.4 Release
Use changesets or release-please → npm publish with provenance (`--provenance`) → GitHub Release → bump the plugin marketplace version. Follow semver. The event schema has its own version (`v` field), and breaking changes go to `/v2/events` while `/v1` keeps working.

---

## 6. Roadmap & effort (one experienced dev, part-time)

| Milestone | Scope | Estimate |
|---|---|---|
| **v0.1 “It works safely”** | Security fixes (§3), CLI `start`/`install-hooks`/`uninstall-hooks`, `files` whitelist, deps split, README + GIF, MIT/asset licences, CI basics | 1.5–2 weeks |
| **v0.2 Plugin** | Claude Code plugin with lazy start, `${CLAUDE_PLUGIN_DATA}` state, redaction, measured fail-fast behaviour on Windows | 1 week |
| **v0.3 Schema** | `/v1/events`, internal refactor onto it, JSON Schema, JS/Python clients, `emit` shim | 2 weeks |
| **v0.4 Adapters I** | Codex (near-clone of Claude Code), Cursor, Gemini CLI, with whisper where supported | 2 weeks |
| **v0.5 Themes** | Theme pack format, move names/verbs out of code, a second minimal theme to prove the format | 2 weeks |
| **v0.6 OTLP** | OTLP/HTTP JSON ingestion (observe-only) | 1 week |
| **v0.7 Adapters II** | Cline plugin, OpenAI Agents SDK + LangGraph Python helpers | 2 weeks |
| **v1.0** | Schema frozen, docs complete, conformance test kit for adapters, a11y pass, performance with 50+ agents | 2 weeks |

Total ≈ 13–14 weeks part-time (≈ 6–7 weeks full-time).

---

## 7. Risks

- **Prompt-injection surface.** Whisper is a remote-control channel into agents that have shell access. One CSRF or rebinding bug and a web page can run commands on the dev's machine. Treat §3 as a release blocker and invite an outside security review before v1.0.
- **Upstream churn.** Hook APIs across vendors change monthly (e.g., Cursor's docs URL now redirects to a rebranded host, and CrewAI tool-event names changed between versions). Fixture-based adapter tests and a "last verified" column in the support matrix keep this manageable.
- **Hook latency** is added to every tool call for every user. Keep the server's p99 under 50 ms and measure the Windows connection-refused cost.
- **Art legal ambiguity.** Model terms may restrict use, and the art may not be copyrightable, so others can reuse it freely.
- **Maintenance load** of 8+ adapters. Keep only Claude Code, Codex and the generic clients "core", and label the rest "community-maintained".

## 8. Open questions for the owner

1. **Name.** Is "Swarm Village" available on npm and GitHub, and is the owner comfortable that "Swarm" overlaps with OpenAI's older Swarm framework and other "swarm" agent tools? Decide before v0.1, because renaming later breaks installs.
2. **Asset licence.** CC0 (maximum reuse) or CC-BY (attribution)? Has the owner checked fal's commercial-use label for `nano-banana-pro` and Google's output terms?
3. **Whisper scope.** Should v0.1 ship whisper on by default, or behind `--enable-whisper` until the security review is done? Recommendation: on by default only once §3 has landed and been tested.
4. **Personal or org repo**, and who else has publish rights for npm and the plugin marketplace?
5. **Persistence.** Is session history/replay wanted? It changes the privacy story (prompts on disk).
6. **Is remote viewing in scope** (e.g., watching a cloud dev box)? It would need real auth and TLS; recommendation: out of scope for v1.
7. **Community skins.** Is the owner willing to review submitted art for IP issues, or should themes live only in third-party npm packages?
