// P3.1 ask probe: proves that an `ask` permission rule reaches ACP and that the answer is honored by the binary.
//
// The adapter's generated policy has no ask rule (edits in the worktree are allowed, bash is denied), so this probe
// writes its own OpenCode config with one bash ask rule and talks ACP to `ef-cli acp` directly, the same framing the
// adapter uses (newline-delimited JSON-RPC over stdio). The command is `git push <local bare repo> HEAD:refs/heads/ask-probe`,
// which matches `git push*`. The model is the named conformance double (provider-double.mjs), so no paid key is used.
//
//   node scripts/opencode-fork/conformance/ask-probe.mjs --binary <ef-cli> --out <dir> --mode reject|allow
//
// reject: the binary must raise session/request_permission, the probe answers reject_once, and the ref must NOT exist in
//         the bare repo (the command was not run).
// allow:  the binary must raise session/request_permission, the probe answers allow_once, and the ref MUST exist in the
//         bare repo (the command ran).
// Exit 0 when the expectation holds, 1 otherwise. Every session/request_permission and session/update is recorded.

import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { startProviderDouble } from "./provider-double.mjs"

const args = process.argv.slice(2)
const flag = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const binary = path.resolve(flag("--binary") ?? "")
const out = path.resolve(flag("--out") ?? "")
const mode = flag("--mode") ?? ""
if (!flag("--binary") || !flag("--out") || (mode !== "reject" && mode !== "allow")) {
  console.error("usage: node ask-probe.mjs --binary <ef-cli> --out <dir> --mode reject|allow")
  process.exit(2)
}

const posix = (target) => target.replaceAll("\\", "/")
const git = (cwd, argv) => spawnSync("git", argv, { cwd, encoding: "utf8", windowsHide: true })

fs.rmSync(out, { recursive: true, force: true })
const worktree = path.join(out, "worktree")
const remote = path.join(out, "remote.git")
const configDir = path.join(out, "config")
const home = path.join(out, "home")
for (const dir of [worktree, configDir, home]) fs.mkdirSync(dir, { recursive: true })

// A worktree with one commit, and a local bare repo as the push target (no network).
fs.writeFileSync(path.join(worktree, "README.md"), "ask probe worktree\n")
git(worktree, ["init", "-q"])
git(worktree, ["add", "README.md"])
git(worktree, ["-c", "user.email=ask@local", "-c", "user.name=ask", "commit", "-q", "-m", "base"])
git(out, ["init", "-q", "--bare", remote])

const double = await startProviderDouble({ bashCommand: `git push "${posix(remote)}" HEAD:refs/heads/ask-probe` })
const config = {
  $schema: "https://opencode.ai/config.json",
  model: "openai-compatible/double-model",
  provider: {
    "openai-compatible": {
      npm: "@ai-sdk/openai-compatible",
      options: { baseURL: `${double.url}/v1`, apiKey: "{env:EF_OPENAI_COMPATIBLE_API_KEY}" },
      models: { "double-model": {} },
    },
  },
  tools: { bash: true },
  // Native rules live under `permissions` (the singular `permission` array is dropped by the fork normalizer). Shell tool is action "shell" in this build; its resources are command prefixes (for example "git push").
  permissions: [
    { action: "shell", resource: "*", effect: "deny" },
    { action: "shell", resource: "git push*", effect: "ask" },
  ],
  plugins: [],
  compaction: { auto: false },
}
fs.writeFileSync(path.join(configDir, "opencode.json"), JSON.stringify(config, null, 2) + "\n")

const env = {
  ...process.env,
  OPENCODE_CONFIG: path.join(configDir, "opencode.json"),
  OPENCODE_CONFIG_DIR: configDir,
  OPENCODE_DISABLE_AUTOUPDATE: "1",
  EF_OPENAI_COMPATIBLE_API_KEY: "conformance-placeholder-not-a-key",
  HOME: home,
  USERPROFILE: home,
  APPDATA: path.join(home, "AppData", "Roaming"),
  LOCALAPPDATA: path.join(home, "AppData", "Local"),
  XDG_CONFIG_HOME: path.join(home, "config"),
  XDG_DATA_HOME: path.join(home, "data"),
  XDG_STATE_HOME: path.join(home, "state"),
  XDG_CACHE_HOME: path.join(home, "cache"),
}

const child = spawn(binary, ["acp"], { cwd: worktree, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
const pending = new Map()
const permissionRequests = []
const updates = []
let nextId = 1
let buffer = ""

function send(message) {
  child.stdin.write(`${JSON.stringify(message)}\n`)
}
function request(method, params, timeoutMs = 120000) {
  const id = nextId++
  send({ jsonrpc: "2.0", id, method, params })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`${method} timed out`))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
  })
}

function chooseOption(options) {
  const wanted = mode === "allow" ? "allow_once" : "reject_once"
  const fallback = mode === "allow" ? "once" : "reject"
  return options.find((option) => option.kind === wanted)?.optionId ?? options.find((option) => option.optionId === fallback)?.optionId ?? fallback
}

function onMessage(message) {
  if (message.id !== undefined && !message.method) {
    const waiting = pending.get(message.id)
    if (!waiting) return
    pending.delete(message.id)
    clearTimeout(waiting.timer)
    if (message.error) waiting.reject(new Error(`${message.error.code}: ${message.error.message}`))
    else waiting.resolve(message.result)
    return
  }
  if (message.method === "session/request_permission" && message.id !== undefined) {
    const options = Array.isArray(message.params?.options) ? message.params.options : []
    const optionId = chooseOption(options)
    permissionRequests.push({ id: message.id, params: message.params, answered: optionId })
    send({ jsonrpc: "2.0", id: message.id, result: { outcome: { outcome: "selected", optionId } } })
    return
  }
  if (message.id !== undefined) {
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `probe does not implement ${message.method}` } })
    return
  }
  if (message.method === "session/update") updates.push(message.params)
}

child.stdout.setEncoding("utf8")
child.stdout.on("data", (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    try {
      onMessage(JSON.parse(line))
    } catch {
      /* ignore non-JSON lines */
    }
  }
})
child.stderr.setEncoding("utf8")
let stderr = ""
child.stderr.on("data", (chunk) => {
  stderr += chunk
})

let result
let failure = null
try {
  await request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "ef-ask-probe", version: "0.0.0" },
  })
  const created = await request("session/new", { cwd: worktree, mcpServers: [] })
  const sessionId = created.sessionId
  result = await request("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "PERMISSION_PROBE_BASH run the ask probe command" }],
  })
} catch (error) {
  failure = error instanceof Error ? error.message : String(error)
}

child.kill()
await new Promise((resolve) => setTimeout(resolve, 500))
await double.close()

const refs = git(remote, ["show-ref"]).stdout ?? ""
const pushed = refs.includes("refs/heads/ask-probe")
const requested = permissionRequests.length > 0
const pass = requested && failure === null && (mode === "allow" ? pushed : !pushed)
const summary = {
  mode,
  binary,
  requested,
  permissionRequests: permissionRequests.map((item) => ({ answered: item.answered, title: item.params?.toolCall?.title, rawInput: item.params?.toolCall?.rawInput, options: item.params?.options?.map((option) => option.optionId + ":" + option.kind) })),
  stopReason: result?.stopReason ?? null,
  refPushed: pushed,
  failure,
  pass,
  doubleRequests: double.requests.length,
  updates: updates.length,
  stderrTail: stderr.slice(-600),
}
fs.writeFileSync(path.join(out, `ask-probe-${mode}.json`), JSON.stringify(summary, null, 2) + "\n")
console.log(
  `ask probe ${mode}: requested=${requested} answered=${permissionRequests[0]?.answered ?? "-"} refPushed=${pushed} stopReason=${summary.stopReason} failure=${failure ?? "none"} => ${pass ? "PASS" : "FAIL"}`,
)
process.exit(pass ? 0 : 1)
