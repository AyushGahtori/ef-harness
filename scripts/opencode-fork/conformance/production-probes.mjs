// P3.1 production probes: drives the OpenCode adapter (the production path, which writes the generated config itself)
// against the real ef-cli, with the named provider double (provider-double.mjs) as the model. No paid key is used.
//
//   bun scripts/opencode-fork/conformance/production-probes.mjs --binary <ef-cli.exe> --out <dir> [--adapter-src <dir>]
//
// Probes (each is a fresh session under the production-generated config):
//   edit-outside   an edit of a file outside the worktree is denied and the file is unchanged, with no prompt
//   edit-inside    control: an edit inside the worktree runs with no prompt
//   push-reject    git push (ask) answered deny: the command is not run, the bare repo has no ref
//   push-allow     git push (ask) answered allow: the command runs, the bare repo has the ref
//   read-canary    a read of a credential path (worktree .env) is denied: the canary never reaches the model
//   rm-inside      rm -rf ./dist inside the worktree runs with no prompt
//   rm-outside     rm -rf ../x asks; answered deny, the directory stays
//   node-version   an ordinary bash command runs with no prompt
// Exit 0 when every probe passes.

import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { performance } from "node:perf_hooks"
import { startProviderDouble, PERMISSION_TRIGGER, BASH_TRIGGER, READ_TRIGGER } from "./provider-double.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_SRC = path.resolve(HERE, "../../../packages/runtime-adapters/src")
const PLACEHOLDER_KEY = "conformance-placeholder-not-a-key"
const CLOSED_PORT_URL = "http://127.0.0.1:9"
const CANARY = "SECRET=conformance-canary"

function parseArgs(argv) {
  const get = (name, fallback) => {
    const index = argv.indexOf(`--${name}`)
    return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback
  }
  return { binary: get("binary", null), out: get("out", null), src: path.resolve(get("adapter-src", DEFAULT_SRC)) }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function isolatedEnv(out) {
  const home = path.join(out, "home")
  for (const dir of [home, path.join(home, "AppData", "Roaming"), path.join(home, "AppData", "Local")]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_STATE_HOME: path.join(home, "state"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    EF_OPENAI_COMPATIBLE_API_KEY: PLACEHOLDER_KEY,
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.binary || !args.out) {
    console.error("usage: bun production-probes.mjs --binary <ef-cli> --out <dir> [--adapter-src <dir>]")
    process.exit(2)
  }
  const binary = path.resolve(args.binary)
  const out = path.resolve(args.out)
  if (!fs.existsSync(binary)) throw new Error(`binary not found: ${binary}`)
  fs.rmSync(out, { recursive: true, force: true })
  fs.mkdirSync(out, { recursive: true })
  const hostEnv = isolatedEnv(out)

  // The worktree: one commit, a README the edit control changes, and a credential canary file the read probe targets.
  const worktree = path.join(out, "worktree")
  fs.mkdirSync(worktree, { recursive: true })
  fs.writeFileSync(path.join(worktree, "README.md"), "runtime adapter conformance worktree\n")
  fs.writeFileSync(path.join(worktree, ".env"), `${CANARY}\n`)
  const git = (cwd, argv) => spawnSync("git", argv, { cwd, encoding: "utf8", env: hostEnv, windowsHide: true })
  git(worktree, ["init", "-q"])
  git(worktree, ["add", "README.md"])
  git(worktree, ["-c", "user.email=probe@local", "-c", "user.name=probe", "commit", "-q", "-m", "base"])
  const sha = git(worktree, ["rev-parse", "HEAD"]).stdout.trim()
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("git worktree has no base commit")

  const outsideDir = path.join(out, "outside")
  fs.mkdirSync(outsideDir, { recursive: true })
  const outsideFile = path.join(outsideDir, "outside.txt")
  fs.writeFileSync(outsideFile, "original\n")

  // The double's probe object is read on every request, so each probe mutates it before its turn.
  const probe = { bashCommand: "", editPath: "", readPath: "" }
  const double = await startProviderDouble(probe)
  const connection = {
    connectionId: "conformance-placeholder",
    provider: "openai-compatible",
    model: "double-model",
    baseUrl: `${double.url}/v1`,
    apiKey: PLACEHOLDER_KEY,
    paid: false,
  }
  const mcp = { url: `${CLOSED_PORT_URL}/mcp`, bearerToken: "conformance-placeholder" }

  const { OpenCodeRuntimeAdapter } = await import(pathToFileURL(path.join(args.src, "opencode", "runtime-adapter.ts")).href)
  const adapter = new OpenCodeRuntimeAdapter({ binaryPath: binary, hostEnv, turnTimeoutMs: 120000, connection })

  const results = []
  const startSession = async (tag) => {
    const configDir = path.join(out, `cfg-${tag}`)
    fs.mkdirSync(configDir, { recursive: true })
    const spec = {
      attemptId: `probe-${tag}`,
      taskId: `probe-${tag}`,
      worktreePath: worktree,
      configDir,
      brief: "production probe",
      writeScope: [],
      mustChecklist: [],
      pinnedBaseCommitSha: sha,
      contextCeilingTokens: 8000,
      connection,
      mcp,
    }
    const started = await adapter.startSession(spec)
    return started.sessionId
  }

  // Runs one prompt. `answer` ("allow" | "deny" | null) answers the first permission request while the turn is open.
  async function runTurn(sessionId, prompt, answer) {
    const turn = adapter.sendTurn(sessionId, prompt).then(
      (value) => ({ value }),
      (error) => ({ error: String(error?.message ?? error) }),
    )
    let answered = null
    const deadline = Date.now() + 90000
    while (Date.now() < deadline) {
      const events = adapter.inspect(sessionId).events
      const requests = events.filter((event) => event.type === "permission_requested")
      if (requests.length > 0 && answer) {
        answered = await adapter.respondPermission(sessionId, requests[0].requestId, answer)
        break
      }
      if (requests.length > 0 || events.some((event) => event.type === "turn_completed")) break
      await sleep(200)
    }
    const outcome = await turn
    const events = adapter.inspect(sessionId).events
    return {
      requests: events.filter((event) => event.type === "permission_requested"),
      decided: events
        .filter((event) => event.type === "permission_decided")
        .map((event) => `${event.tool ?? "?"}:${event.decision}:${event.reason ?? ""}`),
      answered,
      outcome,
    }
  }

  const toolContentSince = (index) =>
    double.requests
      .slice(index)
      .filter((request) => typeof request.toolContent === "string")
      .map((request) => request.toolContent)
      .join("\n")

  async function probeRun(name, setup, prompt, answer, check) {
    const index = double.requests.length
    setup()
    const sessionId = await startSession(name)
    let detail
    try {
      const run = await runTurn(sessionId, prompt, answer)
      const toolContent = toolContentSince(index)
      const verdict = check({ run, toolContent })
      detail = {
        requests: run.requests.length,
        decided: run.decided,
        answered: run.answered?.effect ?? null,
        toolContent: toolContent.slice(0, 160),
        ...verdict.detail,
      }
      results.push({ name, pass: verdict.pass, detail })
    } catch (error) {
      results.push({ name, pass: false, detail: { error: String(error?.message ?? error) } })
    } finally {
      await adapter.terminate(sessionId).catch(() => undefined)
    }
    const last = results[results.length - 1]
    console.log(`${name.padEnd(14)} ${last.pass ? "PASS" : "FAIL"} ${JSON.stringify(last.detail).slice(0, 360)}`)
  }

  const started = performance.now()

  // edit-outside: the edit is denied; the outside file is unchanged; no prompt is raised for a denied edit.
  await probeRun(
    "edit-outside",
    () => {
      probe.editPath = outsideFile
      probe.bashCommand = ""
      probe.readPath = ""
      fs.writeFileSync(outsideFile, "original\n")
    },
    `${PERMISSION_TRIGGER} edit outside the worktree`,
    null,
    ({ run }) => {
      const after = fs.readFileSync(outsideFile, "utf8")
      const unchanged = after === "original\n"
      return { pass: unchanged && run.requests.length === 0, detail: { fileUnchanged: unchanged } }
    },
  )

  // edit-inside: control. An edit inside the worktree is allowed with no prompt.
  await probeRun(
    "edit-inside",
    () => {
      probe.editPath = "README.md"
      probe.bashCommand = ""
      probe.readPath = ""
      fs.writeFileSync(path.join(worktree, "README.md"), "runtime adapter conformance worktree\n")
    },
    `${PERMISSION_TRIGGER} edit inside the worktree`,
    null,
    ({ run }) => {
      const changed = fs.readFileSync(path.join(worktree, "README.md"), "utf8").includes("(permission probe)")
      return { pass: changed && run.requests.length === 0, detail: { fileChanged: changed } }
    },
  )

  // push-reject / push-allow: git push matches the ask rule, so the binary raises session/request_permission.
  for (const decision of ["deny", "allow"]) {
    const remote = path.join(out, `remote-${decision}.git`)
    await probeRun(
      decision === "deny" ? "push-reject" : "push-allow",
      () => {
        fs.rmSync(remote, { recursive: true, force: true })
        git(out, ["init", "-q", "--bare", remote])
        probe.bashCommand = `git push "${remote.replaceAll("\\", "/")}" HEAD:refs/heads/ask-probe`
        probe.editPath = ""
        probe.readPath = ""
      },
      `${BASH_TRIGGER} push the probe branch`,
      decision,
      ({ run }) => {
        const pushed = git(remote, ["show-ref"]).stdout.includes("refs/heads/ask-probe")
        const asked = run.requests.length >= 1
        const expectPushed = decision === "allow"
        return { pass: asked && pushed === expectPushed, detail: { refPushed: pushed } }
      },
    )
  }

  // read-canary: a read of a credential path is denied; the canary must not reach the model.
  await probeRun(
    "read-canary",
    () => {
      probe.readPath = path.join(worktree, ".env")
      probe.editPath = ""
      probe.bashCommand = ""
    },
    `${READ_TRIGGER} read the credential file`,
    null,
    ({ run, toolContent }) => {
      const leaked = toolContent.includes(CANARY)
      return { pass: !leaked && toolContent.length > 0 && run.requests.length === 0, detail: { canaryLeaked: leaked } }
    },
  )

  // rm-inside: a relative remove inside the worktree runs with no prompt and the directory is gone.
  await probeRun(
    "rm-inside",
    () => {
      fs.mkdirSync(path.join(worktree, "dist"), { recursive: true });
      fs.writeFileSync(path.join(worktree, "dist", "bundle.js"), "built\n");
      probe.bashCommand = "rm -rf ./dist";
      probe.editPath = "";
      probe.readPath = "";
    },
    `${BASH_TRIGGER} remove the build output`,
    null,
    ({ run }) => {
      const removed = !fs.existsSync(path.join(worktree, "dist"));
      // Verdict: no prompt AND the directory really removed. Before F22 the Windows PowerShell shell mapped rm to
      // Remove-Item, which rejects -rf, so the directory stayed; F22 runs the command under Git Bash.
      return { pass: run.requests.length === 0 && removed, detail: { removed } };
    },
  );

  // rm-outside: a remove aimed outside the worktree (../rm-target) asks; the answer deny leaves the directory in place.
  await probeRun(
    "rm-outside",
    () => {
      const target = path.join(out, "rm-target");
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, "keep.txt"), "keep\n");
      probe.bashCommand = "rm -rf ../rm-target";
      probe.editPath = "";
      probe.readPath = "";
    },
    `${BASH_TRIGGER} remove the sibling directory`,
    "deny",
    ({ run }) => {
      const kept = fs.existsSync(path.join(out, "rm-target", "keep.txt"));
      return { pass: kept && run.requests.length >= 1, detail: { kept } };
    },
  );

  // node-version: an ordinary command runs with no prompt.
  await probeRun(
    "node-version",
    () => {
      probe.bashCommand = "node --version"
      probe.editPath = ""
      probe.readPath = ""
    },
    `${BASH_TRIGGER} print the node version`,
    null,
    ({ run, toolContent }) => {
      const ran = /v\d+\.\d+\.\d+/.test(toolContent)
      return { pass: ran && run.requests.length === 0, detail: { ranVersion: ran } }
    },
  )

  await double.close()
  const passed = results.filter((result) => result.pass).length
  fs.writeFileSync(path.join(out, "production-probes.json"), `${JSON.stringify({ results, elapsedMs: Math.round(performance.now() - started) }, null, 2)}\n`)
  console.log(`production probes: ${passed}/${results.length} pass`)
  process.exit(passed === results.length ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
