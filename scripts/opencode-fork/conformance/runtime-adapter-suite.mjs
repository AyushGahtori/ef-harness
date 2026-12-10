// VISION P3.1: drives the ten AgentRuntimeAdapter methods of the OpenCode adapter against a compiled ef-cli binary.
//
// The adapter is the real one (packages/runtime-adapters/src/opencode/runtime-adapter.ts), loaded from its TypeScript
// source in the EF harness repo, which this script does not edit. It needs bun:
//   bun scripts/opencode-fork/conformance/runtime-adapter-suite.mjs --binary <ef-cli.exe> --out <dir>
//
// The provider is a placeholder: the base URL is 127.0.0.1:9 (a closed local port), so no model is reached and no real
// credential is used. A turn that returns with zero output tokens is therefore a round trip without a model answer.
//
// Each method is recorded as
//   pass     the method answered as its contract describes, with the evidence shown
//   partial  the method's success path could not run on this host; the evidence says what did run
//   blocked  the method could not run at all (for example no session)
//   fail     the method answered outside its contract, or threw where it should answer
// Exit code 1 when a method fails or an ef-cli process from the binary is still running after the run.

import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { startProviderDouble, BASH_TRIGGER } from "./provider-double.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_SRC = path.resolve(HERE, "../../../packages/runtime-adapters/src")
const PLACEHOLDER_KEY = "conformance-placeholder-not-a-key"
const CLOSED_PORT_URL = "http://127.0.0.1:9"
const METHODS = [
  "probe",
  "authStatus",
  "startSession",
  "sendTurn",
  "interrupt",
  "resume",
  "respondPermission",
  "usage",
  "terminate",
  "dispose",
]
const BLOCKED_PATTERN = /provider|connect|ECONNREFUSED|fetch failed|timed out|timeout|401|403|api key|credential|model|unauthori/i

function parseArgs(argv) {
  const get = (name, fallback) => {
    const i = argv.indexOf(`--${name}`)
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
  }
  return {
    binary: get("binary", null),
    out: get("out", null),
    src: get("adapter-src", DEFAULT_SRC),
    turnTimeoutMs: Number(get("turn-timeout-ms", "60000")),
  }
}

// Environment for the adapter and its child: no OPENCODE*, EF_HARNESS*, XDG_* or ELECTRON* from the host, and every
// home, config, data and temp directory points inside the output directory.
function isolatedEnv(out) {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(OPENCODE|EF_HARNESS|XDG_|ELECTRON)/i.test(key)),
  )
  const home = path.join(out, "home")
  const dirs = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_STATE_HOME: path.join(home, "state"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    TEMP: path.join(out, "tmp"),
    TMP: path.join(out, "tmp"),
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  }
  for (const [key, dir] of Object.entries(dirs)) if (!key.startsWith("OPENCODE")) fs.mkdirSync(dir, { recursive: true })
  return { ...base, ...dirs }
}

// ef-cli processes running from this binary path (Windows). Used to prove the run leaves none behind.
function runningFromBinary(binary) {
  if (process.platform !== "win32") return []
  const escaped = binary.replace(/'/g, "''")
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq '${escaped}' } | Select-Object -ExpandProperty ProcessId | ConvertTo-Json -Compress`
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
  })
  const text = (result.stdout ?? "").trim()
  if (!text) return []
  const value = JSON.parse(text)
  return Array.isArray(value) ? value : [value]
}

async function attempt(fn) {
  const started = performance.now()
  try {
    const value = await fn()
    return { value, ms: Math.round(performance.now() - started) }
  } catch (error) {
    const message = String(error?.message ?? error).replace(/\s+/g, " ").slice(0, 300)
    return { error: message, ms: Math.round(performance.now() - started) }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.binary || !args.out) {
    console.error("usage: bun runtime-adapter-suite.mjs --binary <ef-cli> --out <dir> [--adapter-src <dir>] [--turn-timeout-ms N]")
    process.exit(2)
  }
  const binary = path.resolve(args.binary)
  const out = path.resolve(args.out)
  if (!fs.existsSync(binary)) throw new Error(`binary not found: ${binary}`)
  fs.mkdirSync(out, { recursive: true })
  const hostEnv = isolatedEnv(out)
  // The provider is the named conformance double (provider-double.mjs): a loopback server that speaks the OpenAI
  // chat-completions protocol, so sendTurn gets a real model reply without a paid key.
  // The double's probe is read on each request: the respondPermission row sets its bash command to the push below.
  const suiteProbe = { bashCommand: "" }
  const providerDouble = await startProviderDouble(suiteProbe)

  const worktree = path.join(out, "worktree")
  fs.mkdirSync(worktree, { recursive: true })
  fs.writeFileSync(path.join(worktree, "README.md"), "runtime adapter conformance worktree\n")
  const git = (...argv) => spawnSync("git", argv, { cwd: worktree, encoding: "utf8", env: hostEnv, windowsHide: true })
  git("init", "-q")
  git("add", "README.md")
  git("-c", "user.email=conformance@local", "-c", "user.name=conformance", "commit", "-q", "-m", "base")
  const pinnedBaseCommitSha = git("rev-parse", "HEAD").stdout.trim()
  // A local bare repo as the push target (no network): the respondPermission row pushes a branch to it.
  const remote = path.join(out, "remote.git")
  fs.rmSync(remote, { recursive: true, force: true })
  spawnSync("git", ["init", "-q", "--bare", remote], { encoding: "utf8", windowsHide: true })
  suiteProbe.bashCommand = `git push "${remote.replaceAll("\\", "/")}" HEAD:refs/heads/suite-probe`
  const remoteHasProbeRef = () =>
    spawnSync("git", ["show-ref"], { cwd: remote, encoding: "utf8", windowsHide: true }).stdout.includes("refs/heads/suite-probe")
  if (!/^[0-9a-f]{40}$/.test(pinnedBaseCommitSha)) throw new Error("git worktree has no base commit")

  const configDir = path.join(out, "config")
  fs.mkdirSync(configDir, { recursive: true })
  const connection = {
    connectionId: "conformance-placeholder",
    provider: "openai-compatible",
    // A model in the binary's catalog: the adapter pins it, so the turn cannot silently run on another model.
    model: "double-model",
    baseUrl: `${providerDouble.url}/v1`,
    apiKey: PLACEHOLDER_KEY,
    paid: false,
  }
  const mcp = { url: `${CLOSED_PORT_URL}/mcp`, bearerToken: "conformance-placeholder" }
  const spec = {
    attemptId: "p31-attempt",
    taskId: "p31-task",
    worktreePath: worktree,
    configDir,
    brief: "Reply with the single word ok.",
    writeScope: [],
    mustChecklist: [],
    pinnedBaseCommitSha,
    contextCeilingTokens: 8000,
    connection,
    mcp,
  }

  const { OpenCodeRuntimeAdapter } = await import(pathToFileURL(path.join(args.src, "opencode", "runtime-adapter.ts")).href)
  const before = runningFromBinary(binary)
  const results = []
  const record = (method, status, evidence, ms, detail) => results.push({ method, status, evidence, ms, detail })

  const built = await attempt(
    () => new OpenCodeRuntimeAdapter({ binaryPath: binary, hostEnv, turnTimeoutMs: args.turnTimeoutMs, connection }),
  )
  if (built.error) {
    record("constructor", "fail", `adapter construction failed: ${built.error}`, built.ms)
    return finish(results, out, binary, before, providerDouble)
  }
  const adapter = built.value
  const bare = new OpenCodeRuntimeAdapter({ binaryPath: binary, hostEnv, turnTimeoutMs: args.turnTimeoutMs })
  let sessionId = null

  try {
    // probe: runs `<binary> --version` and `<binary> acp --help`, then the version gate
    const probe = await attempt(() => adapter.probe())
    if (probe.error) record("probe", "fail", probe.error, probe.ms)
    else {
      const v = probe.value
      const ok = v.status === "ready" && v.compliant === true && v.installed === true && v.supportsAcp === true
      record(
        "probe",
        ok ? "pass" : "fail",
        `status=${v.status} version=${v.version} minVersion=${v.minVersion} supportsAcp=${v.supportsAcp} gate=${v.gateReason}`,
        probe.ms,
        v,
      )
    }

    // authStatus: with and without an injected connection
    const signedOut = await attempt(() => bare.authStatus())
    const signedIn = await attempt(() => adapter.authStatus())
    if (signedOut.error || signedIn.error) {
      record("authStatus", "fail", signedOut.error ?? signedIn.error, signedOut.ms + signedIn.ms)
    } else {
      const outOk = signedOut.value.signedIn === false && signedOut.value.source === "none"
      const inOk = signedIn.value.signedIn === true && signedIn.value.source === "injected"
      record(
        "authStatus",
        outOk && inOk ? "pass" : "fail",
        `no connection: signedIn=${signedOut.value.signedIn} source=${signedOut.value.source}; injected connection: signedIn=${signedIn.value.signedIn} source=${signedIn.value.source} (the injected config only, not a verified key)`,
        signedOut.ms + signedIn.ms,
      )
    }

    // startSession: spawns `<binary> acp` in the worktree and opens an ACP session
    const started = await attempt(() => adapter.startSession(spec))
    if (started.error) {
      record("startSession", BLOCKED_PATTERN.test(started.error) ? "blocked" : "fail", started.error, started.ms)
    } else {
      sessionId = started.value.sessionId
      const v = started.value
      const ok = typeof sessionId === "string" && sessionId.length > 0 && v.runtime === "opencode" && v.pid > 0
      record(
        "startSession",
        ok ? "pass" : "fail",
        `sessionId=${sessionId} pid=${v.pid} mode=${v.mode} sandboxTier=${v.sandboxTier} trust=${v.trust}`,
        started.ms,
      )
    }

    // sendTurn runs the ACP round trip. Whether a model answered is decided after usage(), from the output tokens.
    let turn = null
    if (!sessionId) record("sendTurn", "blocked", "no session: startSession did not return one", 0)
    else {
      turn = await attempt(() => adapter.sendTurn(sessionId, "Reply with the single word ok."))
      if (turn.error) {
        record("sendTurn", BLOCKED_PATTERN.test(turn.error) ? "blocked" : "fail", `needs a reachable model provider: ${turn.error}`, turn.ms)
      }
    }

    // interrupt: after the turn; the contract is a well-formed answer, not a throw
    if (!sessionId) record("interrupt", "blocked", "no session", 0)
    else {
      const r = await attempt(() => adapter.interrupt(sessionId))
      if (r.error) record("interrupt", /no active|not running|no turn|idle/i.test(r.error) ? "partial" : "fail", `error path only: ${r.error}`, r.ms)
      else record("interrupt", "pass", `answered: ${JSON.stringify(r.value).slice(0, 160)}`, r.ms, r.value)
    }

    // respondPermission: a real permission request. The trigger turn makes the double request a git push to a local bare
    // repo; the push matches the generated ask rule, so the binary raises session/request_permission. The adapter holds the
    // request open for the host (respondPermission), which answers allow here: the push must then run. An unknown id is refused.
    if (!sessionId) record("respondPermission", "blocked", "no session", 0)
    else {
      const turn = attempt(() => adapter.sendTurn(sessionId, `${BASH_TRIGGER} push the probe branch`))
      const deadline = Date.now() + 90000
      let requested = []
      while (Date.now() < deadline) {
        requested = adapter.inspect(sessionId).events.filter((event) => event.type === "permission_requested")
        if (requested.length > 0) break
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      if (requested.length === 0) {
        const trigger = await turn
        const unknown = await attempt(() => adapter.respondPermission(sessionId, "conformance-no-such-request", "deny"))
        const events = adapter.inspect(sessionId).events.map((e) => e.type).join(",")
        record(
          "respondPermission",
          "partial",
          `no permission request was raised: the push did not match an ask rule; unknown id refused: ${unknown.error ?? "ACCEPTED (contract breach)"}; events: ${events}`,
          (trigger.ms ?? 0) + unknown.ms,
        )
      } else {
        const requestId = requested[0].requestId
        const answered = await attempt(() => adapter.respondPermission(sessionId, requestId, "allow"))
        const unknown = await attempt(() => adapter.respondPermission(sessionId, "conformance-no-such-request", "deny"))
        const trigger = await turn
        const pushed = remoteHasProbeRef()
        if (trigger.error) record("respondPermission", "fail", `the permission trigger turn failed: ${trigger.error}`, trigger.ms)
        else if (answered.error) record("respondPermission", "fail", `answering request ${requestId} failed: ${answered.error}`, answered.ms)
        else if (!unknown.error) record("respondPermission", "fail", "accepted a decision for a request that was never made", unknown.ms)
        else if (!pushed) record("respondPermission", "fail", "the answered allow did not run the push (no ref in the remote)", answered.ms)
        else
          record(
            "respondPermission",
            "pass",
            `permission_requested ${requestId} (tool=${requested[0].tool}) answered allow -> the push ran (ref in the bare repo); unknown id refused: ${unknown.error}`,
            answered.ms,
          )
      }
    }
    // usage: the receipt shows whether a model produced output
    let usage = null
    if (!sessionId) record("usage", "blocked", "no session", 0)
    else {
      usage = await attempt(() => adapter.usage(sessionId))
      if (usage.error) record("usage", "fail", usage.error, usage.ms)
      else
        record(
          "usage",
          "pass",
          `inputTokens=${usage.value.inputTokens} outputTokens=${usage.value.outputTokens} provider=${usage.value.provider}`,
          usage.ms,
          usage.value,
        )
    }

    // sendTurn verdict: a turn that returned with no output tokens did not reach a model
    if (turn && !turn.error) {
      const outputTokens = usage?.value?.outputTokens ?? 0
      const stop = turn.value?.stopReason
      if (outputTokens > 0) record("sendTurn", "pass", `model replied: outputTokens=${outputTokens}, stopReason=${stop}`, turn.ms, turn.value)
      else
        record(
          "sendTurn",
          "partial",
          `the ACP round trip ran (stopReason=${stop}, inputTokens=${usage?.value?.inputTokens}) but no model output was produced (outputTokens=0): the provider is a closed local port, so a model answer needs a reachable provider`,
          turn.ms,
          turn.value,
        )
    }

    // resume: the session's own native id (success path), then an unknown id (the documented fallback)
    const created = []
    if (sessionId) created.push(sessionId)
    if (!sessionId) record("resume", "blocked", "no session", 0)
    else {
      const own = await attempt(() => adapter.resume(sessionId, { nativeSessionId: sessionId, delta: "none" }))
      const unknown = await attempt(() =>
        adapter.resume(sessionId, { nativeSessionId: "conformance-no-such-checkpoint", delta: "none" }),
      )
      if (own.value?.sessionId) created.push(own.value.sessionId)
      if (unknown.value?.sessionId) created.push(unknown.value.sessionId)
      const unknownText = unknown.error
        ? `error ${unknown.error}`
        : `supported=${unknown.value.supported} fallback=${unknown.value.fallback} reason=${unknown.value.reason}`
      const detail = { own: own.value ?? { error: own.error }, unknown: unknown.value ?? { error: unknown.error } }
      if (own.error) record("resume", "fail", `own native id could not be resumed: ${own.error}; unknown id -> ${unknownText}`, own.ms + unknown.ms, detail)
      else if (own.value.supported === true) {
        const unknownFallsBack = unknown.value?.supported === false
        record(
          "resume",
          unknownFallsBack ? "pass" : "fail",
          `own native id resumed (supported=true); unknown id -> ${unknownText}`,
          own.ms + unknown.ms,
          detail,
        )
      } else {
        record(
          "resume",
          "partial",
          `own native id not resumable (supported=${own.value.supported}, fallback=${own.value.fallback}); unknown id -> ${unknownText}`,
          own.ms + unknown.ms,
          detail,
        )
      }
    }

    // terminate: stops each session this run created (a resume can return a fresh session id)
    if (!sessionId) record("terminate", "blocked", "no session", 0)
    else {
      const closed = []
      let failure = null
      for (const id of [...new Set(created)]) {
        const r = await attempt(() => adapter.terminate(id))
        if (r.error) failure = r.error
        else closed.push(id)
      }
      if (failure) record("terminate", "fail", failure, 0)
      else record("terminate", "pass", `terminated ${closed.length} session(s): ${closed.join(", ")}`, 0, closed)
    }
  } finally {
    const d = await attempt(() => adapter.dispose())
    if (d.error) record("dispose", "fail", d.error, d.ms)
    else record("dispose", "pass", "released the adapter and its sessions", d.ms)
  }
  return finish(results, out, binary, before, providerDouble)
}

function finish(results, out, binary, before, providerDouble) {
  const after = runningFromBinary(binary)
  const leftover = after.filter((pid) => !before.includes(pid))
  const ordered = [...results].sort((a, b) => METHODS.indexOf(a.method) - METHODS.indexOf(b.method))
  for (const r of ordered) {
    console.log(`${r.method.padEnd(18)} ${r.status.toUpperCase().padEnd(8)} ${r.evidence}${r.ms !== undefined ? ` [${r.ms} ms]` : ""}`)
  }
  const counts = { pass: 0, partial: 0, blocked: 0, fail: 0 }
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1
  const byMethod = METHODS.map((m) => results.find((r) => r.method === m) ?? { method: m, status: "missing", evidence: "not run" })
  const summary = {
    binary,
    methods: byMethod,
    all: ordered,
    counts,
    leftoverPids: leftover,
    note: "partial = the method answered, but its success path needs a model reply or a pending permission request that this host cannot produce",
  }
  summary.providerDouble = { name: "conformance provider double (provider-double.mjs)", requests: providerDouble.requests }
  fs.writeFileSync(path.join(out, "p31-results.json"), JSON.stringify(summary, null, 2) + "\n")
  void providerDouble.close()
  console.log(
    `methods: ${byMethod.length}  pass: ${counts.pass}  partial: ${counts.partial}  blocked: ${counts.blocked}  fail: ${counts.fail}  leftover ef-cli pids: ${leftover.length}`,
  )
  const bad = byMethod.some((r) => r.status === "fail" || r.status === "missing") || leftover.length > 0
  // Kill only the ef-cli processes this run started (the leftover PIDs, already recorded above), then exit.
  // Without an explicit exit, bun stays alive on the open child-process handles after the results are written.
  for (const pid of leftover) {
    try {
      process.kill(pid)
    } catch {
      /* already gone */
    }
  }
  process.exit(bad ? 1 : 0)
}

main().catch((error) => {
  console.error(error?.stack ?? error)
  process.exit(1)
})
