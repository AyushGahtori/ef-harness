// Live probe for the model pin: runs the real OpenCode adapter against a patched ef-cli.exe and checks
// that the configured model is pinned (a turn cannot silently run on another model), that an unknown
// model is refused, and that an unset model is refused before any process starts.
//
// usage: bun scripts/opencode-fork/conformance/model-pin-probe.mjs --binary <ef-cli.exe> --out <dir>
// exit 0 only when all three checks behave as expected. The provider is a closed local port.
import fs from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath, pathToFileURL } from "node:url"

const CLOSED_PORT_URL = "http://127.0.0.1:9"
const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(here, "../../../packages/runtime-adapters/src")

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : null
}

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
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true })
  return { ...base, ...dirs }
}

async function outcome(promise) {
  try {
    return { ok: true, value: await promise }
  } catch (error) {
    return { ok: false, code: error?.code, message: String(error?.message ?? error) }
  }
}

async function main() {
  const binary = path.resolve(arg("binary") ?? "")
  const out = path.resolve(arg("out") ?? "")
  if (!arg("binary") || !arg("out")) {
    console.error("usage: bun model-pin-probe.mjs --binary <ef-cli.exe> --out <dir>")
    process.exit(2)
  }
  fs.rmSync(out, { recursive: true, force: true })
  fs.mkdirSync(out, { recursive: true })
  const hostEnv = isolatedEnv(out)
  const worktree = path.join(out, "worktree")
  fs.mkdirSync(worktree, { recursive: true })
  fs.writeFileSync(path.join(worktree, "README.md"), "model pin probe\n")
  const git = (...argv) => spawnSync("git", argv, { cwd: worktree, encoding: "utf8", env: hostEnv, windowsHide: true })
  git("init", "-q")
  git("add", "README.md")
  git("-c", "user.email=conformance@local", "-c", "user.name=conformance", "commit", "-q", "-m", "base")
  const sha = git("rev-parse", "HEAD").stdout.trim()
  const configDir = path.join(out, "config")
  fs.mkdirSync(configDir, { recursive: true })

  const { OpenCodeRuntimeAdapter } = await import(pathToFileURL(path.join(SRC, "opencode", "runtime-adapter.ts")).href)
  const spec = (model) => ({
    attemptId: "pin-probe",
    taskId: "pin-probe",
    worktreePath: worktree,
    configDir,
    brief: "Reply with the single word ok.",
    writeScope: [],
    mustChecklist: [],
    pinnedBaseCommitSha: sha,
    contextCeilingTokens: 8000,
    connection: { connectionId: "pin-probe", provider: "openai", model, baseUrl: `${CLOSED_PORT_URL}/v1`, apiKey: "pin-probe-placeholder-not-a-key", paid: false },
    mcp: { url: `${CLOSED_PORT_URL}/mcp`, bearerToken: "pin-probe" },
  })
  const adapter = new OpenCodeRuntimeAdapter({ binaryPath: binary, hostEnv, turnTimeoutMs: 60000 })
  const results = []
  try {
    // 1. pinned catalog model: the session starts, and a turn is routed to openai (closed port), not to a free model
    const started = await outcome(adapter.startSession(spec("gpt-5.2")))
    if (!started.ok) {
      results.push({ check: "pinned model starts", pass: false, detail: started.message })
    } else {
      const id = started.value.sessionId
      const turn = await outcome(adapter.sendTurn(id, "Reply with the single word ok."))
      const routed = !turn.ok && turn.code === "provider_unreachable" && /model provider unreachable: openai/.test(turn.message)
      results.push({ check: "pinned gpt-5.2 starts and routes to openai", pass: routed, detail: turn.ok ? `answered: ${JSON.stringify(turn.value).slice(0, 160)}` : turn.message })
      await adapter.terminate(id)
    }
    // 2. a model the binary does not have: refused, no silent fallback
    const unknown = await outcome(adapter.startSession(spec("not-in-catalog")))
    results.push({
      check: "unknown model is refused (no fallback)",
      // The refusal happens at session/new (the catalog reads the configured default), before any pin.
      pass: !unknown.ok && /refusing to run on another model/.test(unknown.message),
      detail: unknown.ok ? `started session ${unknown.value.sessionId} instead of refusing` : unknown.message,
    })
    // 3. no model configured: refused before any process starts
    const unset = await outcome(adapter.startSession(spec("")))
    results.push({
      check: "unset model is refused before spawn",
      pass: !unset.ok && unset.code === "model_not_configured",
      detail: unset.ok ? "started a session with no model" : unset.message,
    })
  } finally {
    await adapter.dispose()
  }
  for (const r of results) console.log(`${r.check.padEnd(44)} ${r.pass ? "PASS" : "FAIL"}  ${r.detail}`)
  const failed = results.filter((r) => !r.pass).length
  console.log(`checks: ${results.length}  failed: ${failed}`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error?.stack ?? error)
  process.exit(1)
})
