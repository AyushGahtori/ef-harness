# Phase 0 spikes: EF Harness x OpenCode fusion (track A)

Everything here ran against **stock OpenCode v2.4.5** (no fork, no patches), installed in a scratch folder and started
in a throwaway sandbox (every `XDG_*` folder and `OPENCODE_TEST_HOME` redirected, random loopback port, random
password). Nothing touches the installed EF Harness app, `%LOCALAPPDATA%\EFHarness`, or `~/.config/opencode`.
Each spike has a driver script and a machine-written result in `results/`.

## Verdicts at a glance

| Spike                                                        | Verdict                                       | Decision recorded                                                                                                           |
| ------------------------------------------------------------ | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| S1 Bun sidecar holds the harnessd pipe                       | **Pass**                                      | 10-minute soak, 8298 of 8298 events, no gap, no duplicate, outage resume works                                              |
| S2 plugin supplies `ef-harness/brain` and emits a `question` | **Pass** (GUI rendering not eyeballed)        | `aisdk.hook("language")` works; `http.request` fallback also proven                                                         |
| S3 `synthetic({resume:false})`                               | **Pass**, with a caveat                       | Zero model requests for ten items; they sit in the inbox and are delivered with the next run                                |
| S4 embed OpenCode UI in a `WebContentsView`                  | **Pass** for embedding, preload and pipe port | Renders in the repo's pinned Electron; the "live worker sprites" Office tab itself is Phase 1 work                          |
| S5 plugin reads a connected provider key                     | **Pass**                                      | `integration.connection.resolve()` yields the key: **choose "resolve", skip dual-write**                                    |
| S6 v2 ACP engine runs an EF worker attempt                   | **Pass** (live, DeepSeek)                     | `build.task_accepted` reached on stock v2.4.5; H6 must fix usage parsing, config keys, version pin; leased MCP unproven     |
| S7 plugin can veto `session.revert.stage`                    | **Documented: no**                            | Observable after the fact only; **a fork hook is needed** if a veto is required                                             |
| S8 harnessd can import OpenCode's request builders           | **Pass**                                      | `@opencode/ai@2.4.5` imports in Node 24; DeepSeek, OpenAI and Anthropic request bodies are byte-identical to stock OpenCode |

## How to reproduce

```powershell
# once: the stock binary (do not install it globally)
#   download opencode-windows-x64.zip from the official OpenCode v2.4.5 release and extract opencode.exe
#   zip sha256 81c16317fe4edc8cdc550219b059cf57baa585bbf63c0233700add9eefe04c20
#   exe sha256 860f7170dc786f96d56538b6983da4fd1c5b52bece8e2ecc302a5fd94760d3c6
$env:OPENCODE_V245_EXE = "C:\path\to\opencode.exe"
cd spikes\opencode-fusion
npm install                         # pins @opencode/ai@2.4.5 (S8). Not a pnpm workspace member on purpose.
node s2-brain-model.mjs             # S2 + S3 + S7   (node s2-brain-model.mjs http  for the fallback)
node s5-key-handoff.mjs             # S5
node s8-request-builders.mjs        # S8
node s4-electron-embed.mjs          # S4 (opens a window for about 15 seconds, it must be visible to render)
node s6-acp-handshake.mjs           # S6 keyless part
node s1-pipe-soak.mjs 600 20        # S1 (needs `pnpm build` of the daemon and `node scripts/copy-build-assets.mjs`)
```

All of these are quick (under two minutes) except S1, which runs for ten minutes by design.

## S1: can the Bun sidecar hold the harnessd named pipe

**Pass.** The probe plugin runs inside OpenCode's Bun runtime (1.4.4) and connects to an isolated harnessd over a
Windows named pipe, does `session.hello`, `snapshot.get` and `events.subscribe`, then holds the subscription for ten
minutes while a generator drives 20 build toggles per second.

- 8298 events produced, 8298 received, `lastSeq` 8308 equals the daemon's own final sequence. No gaps, no duplicates,
  19 heartbeat pings, 0 failures.
- A forced outage at the halfway point (pipe closed while events kept flowing) resumed from the last seen sequence with
  no loss.
- Bun connects to a Windows named pipe with plain `net.connect`, and the repo's real `FrameCodec` and JSON-RPC helpers
  import directly (Bun runs the TypeScript, no build step).

**Finding (needs fixing before Phase 1):** `@ef-harness/ipc`'s `NamedPipeClient` cannot talk to the current daemon.
`session.hello` is rejected as invalid because the daemon answers `capabilities` as an array while the client requires
an object, and the client also discards `events.batch` notifications. The desktop app uses its own
`apps/desktop/src/bootstrap/pipe-client.ts`. The spike therefore builds on the frame codec directly
(`lib/pipe-rpc.mjs`, `probe-plugin/s1-pipe-bridge.ts`). **Phase 1 should either fix `NamedPipeClient` or reuse the
desktop client.**

## S2: `ef-harness/brain` via `aisdk.hook("language")`, native question form

**Pass**, verified through OpenCode's real HTTP API on the real server binary.

- The plugin loads from `<project>/.opencode/plugins/` (v2 Promise API), registers provider `ef-harness`, model
  `brain`, and agent `ef-company`. The agent becomes the **default** agent: the first turn of a fresh session runs as
  `ef-company` on `ef-harness/brain` with no explicit selection.
- Text and a reasoning part stream from the virtual model into the transcript.
- A `question` tool call with two questions becomes a native **form**: field `q0` single-select with the recommended
  option first, `q1` multiselect, free-text answer enabled automatically (`custom:true`). Replying to the form sends
  the answers back to the virtual model as a tool result on the next model request; dismissing it ends the turn
  cleanly with no further model call.
- **Fallback proven:** the same flow works through a plain OpenAI-compatible provider plus an `http.request` hook
  answering with SSE (`results/S2-fallback-http.json`, 25 of 25 checks).

Not verified: that the form _looks right_ in Desktop and the TUI. The form is pending in the server, which is what every
client renders from, but I did not eyeball those clients. Worth one manual look in Phase 1.

## S3: `synthetic({resume:false})` does not start the agent

**Pass.** Ten synthetic milestone items were added with a model-request counter watching: zero new requests. The
control (`resume:true`) did start the agent, so the counter works.

**Caveat for Phase 1:** with `resume:false` the items are held in the session **inbox**, not the transcript. They are
delivered to the model (and become transcript items) with the **next** run. A milestone feed that must appear
immediately in the transcript while the agent is idle will need a different path.

## S4: embed the stock UI in a `WebContentsView`

**Pass.** A throwaway Electron shell (the repo-pinned Electron 45.3.4) loads the stock OpenCode UI, served by
`opencode serve`, into a `WebContentsView` beside its own content. Verified: the UI loads and renders (title "OpenCode",
real DOM, no console errors; see `results/s4-opencode-embedded.png` for the captured view); our own preload runs on
the stock page and a `MessagePort` (the "pipe port") round-trips between main and the preload; the view follows window
resizes; and the credential is injected through the view's own session partition (`persist:` partition and
`webRequest` header), so it cannot reach the shell's session.

Things Phase 1 must know:

- The server is password-protected (Basic auth); the UI calls `/api/info` and `/api/event` and gets 401 without it.
  Header injection per session partition worked for all 388 requests of a short run.
- The UI keeps an SSE stream open, so **`did-finish-load` may fire late and `loadURL` may not settle** on its own;
  wait for `dom-ready`.
- **A hidden window (`show:false`) does not render or answer `executeJavaScript`** on this machine. Tests that need
  the embedded page must show a window.

Not covered: the Office tab with live worker sprites. That is Phase 1 (it needs the real preload and pipe wiring); the
spike shows nothing blocks it.

## S5: reading the connected provider key

**Pass.** After a key is connected through OpenCode's own `POST /api/integration/:id/connect/key`, the plugin's
`ctx.integration.connection.active()` returns the connection and `resolve()` returns `{type:"key", key:"..."}`.
**Decision: choose "resolve"; the dual-write settings form is not needed.**

Security note worth acting on: `GET /api/credential` (behind the server password) returns stored keys in clear text.
The plugin path is fine, but anything holding the server password can read every key. Keep the server password out of
the renderer and never expose the OpenCode port beyond loopback.

## S7: veto `session.revert.stage`

**Documented: no.** A plugin can observe the revert as an event (`session.revert.staged`) only after it has happened;
no plugin hook runs for revert, so there is nothing to return a veto from. **Decision: if EF needs to block or rewrite a
revert on an EF session, the fork must add one hook (raising the patch budget by one, per section 15.4 F).** If
after-the-fact observation plus a compensating action is enough, no fork hook is needed.

## S8: harnessd importing `@opencode/ai` request builders

**Pass.** The published `@opencode/ai@2.4.5` imports as plain ESM under Node 24.16 with no Bun. For the same prompt:

| Family    | Package                                   | Path                   | Body                       |
| --------- | ----------------------------------------- | ---------------------- | -------------------------- |
| DeepSeek  | `@opencode/ai/providers/deepseek`         | `/v1/chat/completions` | byte-identical (132 bytes) |
| OpenAI    | `@opencode/ai/providers/openai/responses` | `/v1/responses`        | byte-identical (190 bytes) |
| Anthropic | `@opencode/ai/providers/anthropic`        | `/v1/messages`         | byte-identical (175 bytes) |

Method: a loopback capture server records the raw bytes stock OpenCode sends for `POST /api/experimental/generate/text`
and the bytes the library sends for the same input, then compares them. Headers other than `user-agent` matched too
(`anthropic-version`, `anthropic-beta`).

Caveats: (1) comparison covers a basic one-message prompt; tool definitions, system prompts and cache markers need the
same comparison in Phase 1 before relying on it. (2) The library adds `?beta=true` to the Anthropic path only when the
provider id is exactly `anthropic`; the spike used loopback provider ids, so the path comparison ignores the query
string. With the real id both sides add it. (3) `generate/text` runs on the **server's base (global) configuration**,
not the project configuration.

## S6: does the v2 ACP engine run an EF worker attempt

**Pass on the live criterion, with a list of what the H6 port must still change.** Run with the DeepSeek test key
Ayush supplied (never printed or committed), in a sandbox (XDG and test-home folders redirected, temp profile), with
`OPENCODE_BIN` pointing at the stock v2.4.5 binary, so the installed app was not involved. The loopback relay is the
only path to DeepSeek.

- `PROBE_STAGE=agent`: session started, one permission request for `edit` decided "allow" by the write-scope rule, `src/hello.ts`
  written, turn ended `end_turn`.
- `PROBE_STAGE=build`: runtime probe reported v2.4.5 with `supportsAcp:true`; Gate 0 passed; `build.task_started`, 13 relay calls to
  DeepSeek (all 200, 0.5 to 0.9 s each), audit passed, red-before-green, `build.check_executed` pass,
  **`build.task_accepted`**, `build.feature_landed`, `build.completed` (1 accepted, 122 s). `harness/integration` contains the
  generated `src/hello.ts`. The first attempt died in Gate 0 on a one-off headless Chromium screenshot error and passed on retry.
- Keyless handshake (`s6-acp-handshake.mjs`): `initialize`, `session/new`, and a clean `-32000` auth error with no provider.

**What the H6 port must change (found, not done; the port belongs to Phase 5):**

1. **Usage and cost accounting.** v2 reports `usage_update` as `{used, size, cost:{amount, currency:"USD"}}` (total tokens only).
   The adapter parses an input/output split and `costMicroUsd`/`cost.usd`, so the live run's `usage_reported` was all zeros.
   Parse `used` and `cost.amount`, or take usage from the relay, which sees the real response bodies.
2. **Config keys.** `config-generator.ts` writes v1 keys (`provider.<id>.options.baseURL`, `tools`, `permission`, `mcp`,
   `compaction.auto`). v2 migrates them: baseURL honoured (model list showed the loopback URL), `edit: ask` honoured, the
   `ef-harness` MCP server is attempted. Move to native v2 keys so nothing depends on the migration layer. Only DeepSeek was
   verified live; S8 saw built-in OpenAI and Anthropic ignore a native-key `baseURL` override, so **verify per provider and keep
   the loopback assertion**.
3. **Version gate.** `DEFAULT_OPENCODE_MIN_VERSION = "1.0.0"` with no upper bound let 2.4.5 through unchecked. Pin the bundled
   version and add a tested 2.x range.
4. **Leased MCP tools unverified.** No `kb.*` or `harness.*` tool call appeared in either live run, so v2 actually using the leased
   `ef-harness` MCP server is not yet proven. The H6 conformance run must cover it.
5. **ACP tool kind.** The adapter comment says 1.19 reports kind `edit` for both `edit` and `write`; v2 showed `edit` for the
   file creation here, but `write` was not separately exercised.
6. Minor: a Node `DEP0190` warning (args with `shell:true`) from the Windows spawn path.

The plan's risk "v2 ACP worker regression" drops from High to Medium: the happy path works unchanged on stock v2.4.5.

## What Phase 1 can rely on

- Stock v2.4.5 plus a plugin in `.opencode/plugins/` is enough for: the pipe connection from the Bun sidecar (S1), the
  EF agent and `brain` model with native question forms (S2), key access (S5), and request builders reusable from
  harnessd (S8). No fork needed for these.
- The Electron shell can host the stock UI (S4).

## What is blocked or open

- H6 port items from S6 (usage parsing, native v2 config keys, version pin, leased-MCP proof): Phase 5.
- A veto on revert requires one fork hook (S7); decide whether it is needed.
- `NamedPipeClient` does not work against the current daemon (S1 finding).
- Milestone items added with `resume:false` are not in the transcript until the next run (S3).
- GUI rendering of question forms in Desktop and TUI was not eyeballed (S2); the S4 screenshot is of the embedded UI
  only.

## Incident worth knowing about

While trying to point the built-in OpenAI and Anthropic providers at the loopback capture server through config
`baseURL`, OpenCode ignored the override and sent two requests carrying **fake keys** to the real `api.openai.com` and
`api.anthropic.com` (both answered 401; nothing private or real was in them). I switched to custom loopback providers
plus a safety assertion that refuses to issue a request unless the model routes to the loopback address. Lesson for
tests: never rely on a built-in provider's `baseURL` override.

## Files

- `probe-plugin/ef-spike-plugin.js`, `probe-plugin/s1-pipe-bridge.ts`: the plugin and its Bun-side pipe soak.
- `probe-electron/main.cjs`, `probe-electron/preload.cjs`: the S4 Electron probe.
- `lib/`: isolated-server launcher, pipe client, loopback capture server (a named test double for a paid provider: it
  records the real client bytes and answers minimally).
- `s1`, `s2`, `s4`, `s5`, `s6`, `s8` driver scripts and `results/*.json` (the recorded outcomes).
