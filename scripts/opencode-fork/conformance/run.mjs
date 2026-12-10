#!/usr/bin/env node
// Conformance run: the stock OpenCode v2.4.5 build against the EF patched build, with the same inputs on each side.
//
//   node scripts/opencode-fork/conformance/run.mjs --build --stock-tree <stock checkout> --patched-tree <clone> \
//        [--dist <dir>] [--out <dir>] [--only <substring>]
//   node scripts/opencode-fork/conformance/run.mjs --stock-exe <opencode.exe> --patched-exe <ef-cli.exe> [--out <dir>]
//
// --build compiles both single-target binaries first (channel latest, version from packages/cli/package.json).
// Exit status is 0 only when every row passes. The table is printed; results.json is written to --out.

import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { BRANDING_TOKENS, explicitRows } from "./cases.mjs"
import { diffPointers, subcommandsOf } from "./helpers.mjs"
import { mapPatchedToStock, normalize } from "./normalize.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HELP_TOKENS = ["F12", "F4"]
const EXEC_TIMEOUT_MS = 120000
const SERVE_PASSWORD = "conformance-probe"

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const opts = { build: false, only: null, out: null, dist: null, stockTree: null, patchedTree: null, stockExe: null, patchedExe: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      i += 1
      if (argv[i] === undefined) throw new Error(`${arg} needs a value`)
      return argv[i]
    }
    if (arg === "--build") opts.build = true
    else if (arg === "--only") opts.only = next()
    else if (arg === "--out") opts.out = next()
    else if (arg === "--dist") opts.dist = next()
    else if (arg === "--stock-tree") opts.stockTree = next()
    else if (arg === "--patched-tree") opts.patchedTree = next()
    else if (arg === "--stock-exe") opts.stockExe = next()
    else if (arg === "--patched-exe") opts.patchedExe = next()
    else throw new Error(`unknown argument ${arg}`)
  }
  return opts
}

// ---------------------------------------------------------------- building

function treeVersion(tree) {
  return JSON.parse(fs.readFileSync(path.join(tree, "packages", "cli", "package.json"), "utf8")).version
}

function findBinary(outdir) {
  const found = []
  for (const sub of fs.readdirSync(outdir, { withFileTypes: true })) {
    if (!sub.isDirectory()) continue
    const bin = path.join(outdir, sub.name, "bin")
    if (!fs.existsSync(bin)) continue
    for (const file of fs.readdirSync(bin)) if (/^(opencode|ef-cli)(\.exe)?$/.test(file)) found.push(path.join(bin, file))
  }
  if (found.length !== 1) throw new Error(`expected one built binary under ${outdir}, found ${found.length}`)
  return found[0]
}

async function buildBinary(tree, outdir, logFile) {
  const cli = path.join(tree, "packages", "cli")
  fs.mkdirSync(outdir, { recursive: true })
  const env = { ...process.env, OPENCODE_CHANNEL: "latest", OPENCODE_VERSION: treeVersion(tree) }
  const result = await run(process.env.BUN ?? "bun", [
    "run",
    "script/build.ts",
    "--single",
    "--skip-install",
    "--skip-web-ui",
    "--skip-ripgrep",
    `--outdir=${outdir}`,
  ], { cwd: cli, env, timeoutMs: 45 * 60 * 1000 })
  fs.writeFileSync(logFile, result.stdout + result.stderr)
  if (result.code !== 0) throw new Error(`build of ${tree} failed with exit ${result.code}; see ${logFile}`)
  return findBinary(outdir)
}

// ---------------------------------------------------------------- processes

function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(OPENCODE|EF_HARNESS|XDG_|ELECTRON)/.test(key)))
}

function run(exe, argv, { cwd, env, timeoutMs = EXEC_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const child = spawn(exe, argv, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    let timedOut = false
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    child.on("error", (error) => {
      clearTimeout(timer)
      resolve({ code: -1, stdout, stderr: stderr + String(error), timedOut })
    })
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      resolve({ code: code ?? (signal ? `signal ${signal}` : -1), stdout, stderr, timedOut })
    })
  })
}

function combined(result) {
  if (!result.stderr) return result.stdout
  const sep = result.stdout && !result.stdout.endsWith("\n") ? "\n" : ""
  return `${result.stdout}${sep}[stderr]\n${result.stderr}`
}

// ---------------------------------------------------------------- isolation

function makeIso(base, label) {
  const dir = fs.mkdtempSync(path.join(base, `${label}-`))
  const sub = (name) => {
    const p = path.join(dir, name)
    fs.mkdirSync(p, { recursive: true })
    return p
  }
  const iso = {
    dir,
    home: sub("home"),
    data: sub("data"),
    cache: sub("cache"),
    config: sub("config"),
    state: sub("state"),
    appdata: sub("appdata"),
    localappdata: sub("localappdata"),
    project: sub("project"),
    tmp: sub("tmp"),
  }
  iso.env = {
    ...cleanEnv(),
    XDG_DATA_HOME: iso.data,
    XDG_CACHE_HOME: iso.cache,
    XDG_CONFIG_HOME: iso.config,
    XDG_STATE_HOME: iso.state,
    HOME: iso.home,
    USERPROFILE: iso.home,
    APPDATA: iso.appdata,
    LOCALAPPDATA: iso.localappdata,
    TEMP: iso.tmp,
    TMP: iso.tmp,
    OPENCODE_TEST_HOME: iso.home,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
  }
  return iso
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function portFree(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" })
    socket.setTimeout(2000)
    socket.on("connect", () => {
      socket.destroy()
      resolve(false)
    })
    socket.on("error", () => resolve(true))
    socket.on("timeout", () => {
      socket.destroy()
      resolve(true)
    })
  })
}

function resolveEnv(spec, base) {
  const env = { ...base }
  for (const [key, value] of Object.entries(spec ?? {})) env[key] = typeof value === "function" ? value() : value
  return env
}

function captureGlobalConfig(iso) {
  for (const dir of ["opencode", "ef-harness"]) {
    for (const name of ["opencode.json", "opencode.jsonc"]) {
      const file = path.join(iso.config, dir, name)
      if (fs.existsSync(file)) return fs.readFileSync(file, "utf8")
    }
  }
  return null
}

// The managed service's registration file (service.json). It records the URL the service listens on and the password
// it expects (Basic auth, user "opencode"); there is no separate port field.
function readRegistration(iso) {
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return []
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) return walk(p)
      return /^service.*\.json$/.test(entry.name) ? [p] : []
    })
  }
  for (const file of [...walk(iso.state), ...walk(iso.data)]) {
    try {
      const json = JSON.parse(fs.readFileSync(file, "utf8"))
      if (typeof json.url === "string") return json
    } catch {
      // not a service file we can read
    }
  }
  return undefined
}

function captureManagedPort(iso) {
  const registration = readRegistration(iso)
  return registration ? Number(new URL(registration.url).port) || undefined : undefined
}

// ---------------------------------------------------------------- row execution

// Placeholders for the per-run isolation root, the project, the binary directory and the fixtures. The real home
// directory is mapped too, in case a path leaks through output.
function sideContext(iso, side) {
  return {
    roots: [
      [iso.dir, "<ISO>"],
      [iso.project, "<PROJECT>"],
      [side.binDir, "<BIN>"],
      [side.fixturesRoot, "<FIXTURES>"],
      [os.homedir(), "<HOME>"],
    ],
  }
}

// Any command that talks to the server (not --help) may start the managed background service in its isolation, so every
// such run stops that service with the same environment before the directory is removed. Stopping by name is never used.
async function execRow(row, side, base) {
  const iso = makeIso(base, side.label)
  try {
    row.setup?.(iso)
    const env = resolveEnv(row.env, iso.env)
    const result = await run(side.exe, row.run.argv, { cwd: iso.project, env, timeoutMs: row.run.timeoutMs })
    const raw = combined(result)
    const captured = { globalConfig: captureGlobalConfig(iso), managedPort: captureManagedPort(iso) }
    if (!row.auto) await run(side.exe, ["service", "stop"], { cwd: iso.project, env, timeoutMs: 60000 })
    return {
      label: side.label,
      code: result.code,
      timedOut: result.timedOut,
      raw,
      text: normalize(raw, sideContext(iso, side)),
      captured,
    }
  } finally {
    await removeDir(iso.dir)
  }
}

// A process that is still closing can hold a file open for a moment on Windows; retry before giving up.
async function removeDir(dir) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
      return true
    } catch {
      await new Promise((r) => setTimeout(r, 700))
    }
  }
  LEFTOVERS.push(dir)
  return false
}

const LEFTOVERS = []

function startupPortText(text, port) {
  return text.split(`:${port}`).join(":<PORT>")
}

async function serveRun(side, base) {
  const iso = makeIso(base, `${side.label}-serve`)
  const port = await freePort()
  let output = ""
  // A fixed test password, set in the environment so the server does not print a random one. Basic auth, user "opencode".
  const auth = `Basic ${Buffer.from(`opencode:${SERVE_PASSWORD}`).toString("base64")}`
  const child = spawn(side.exe, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: iso.project,
    env: { ...iso.env, OPENCODE_SERVER_PASSWORD: SERVE_PASSWORD },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  })
  child.stdout.on("data", (chunk) => (output += chunk))
  child.stderr.on("data", (chunk) => (output += chunk))
  const exited = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal })))
  let exit = null
  let openapi = null
  let ready = false
  try {
    const deadline = Date.now() + 90000
    while (Date.now() < deadline && exit === null) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/openapi.json`, {
          headers: { authorization: auth },
          signal: AbortSignal.timeout(2000),
        })
        if (response.ok) {
          openapi = await response.json()
          ready = true
          break
        }
      } catch {
        // not listening yet
      }
      await new Promise((r) => setTimeout(r, 300))
      if (child.exitCode !== null || child.signalCode !== null) break
    }
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM")
    const outcome = await Promise.race([exited, new Promise((r) => setTimeout(() => r("timeout"), 20000))])
    const timedOut = outcome === "timeout"
    exit = { code: timedOut ? null : outcome.code, signal: timedOut ? null : outcome.signal, timedOut }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await removeDir(iso.dir)
  }
  const freed = await portFree(port)
  return {
    label: side.label,
    code: exit.code ?? exit.signal,
    timedOut: exit.timedOut,
    raw: output,
    text: normalize(startupPortText(output, port), sideContext(iso, side)),
    captured: {},
    ready,
    exit,
    freed,
    openapi,
  }
}

function basicAuth(password) {
  return `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
}

async function probeOpenApi(registration) {
  try {
    const response = await fetch(new URL("/openapi.json", registration.url), {
      headers: { authorization: basicAuth(registration.password) },
      signal: AbortSignal.timeout(3000),
    })
    return response.ok
  } catch {
    return false
  }
}

async function waitForOpenApi(registration) {
  const deadline = Date.now() + 90000
  while (Date.now() < deadline) {
    if (await probeOpenApi(registration)) return true
    await new Promise((r) => setTimeout(r, 500))
  }
  return false
}

// Starts the managed service of each side at the same time, each in its own isolation, then probes all of them in the
// same tick: a service answers with its own credentials while the other one runs. Each side is stopped with
// `service stop` under its own environment before its isolation is removed. The result has the shape execRow returns,
// so the row's classification applies unchanged. If the two sides shared a port, one start would fail or attach.
async function concurrentServiceRun(sides, argv, base) {
  const isos = sides.map((side) => makeIso(base, `${side.label}-concurrent`))
  try {
    const starts = await Promise.all(
      sides.map((side, i) => run(side.exe, argv, { cwd: isos[i].project, env: isos[i].env, timeoutMs: EXEC_TIMEOUT_MS })),
    )
    const registrations = isos.map((iso) => readRegistration(iso))
    const ready = await Promise.all(registrations.map((reg) => (reg ? waitForOpenApi(reg) : false)))
    const together = await Promise.all(registrations.map((reg) => (reg ? probeOpenApi(reg) : false)))
    return sides.map((side, i) => {
      const raw = combined(starts[i])
      return {
        label: side.label,
        code: starts[i].code,
        timedOut: starts[i].timedOut,
        raw,
        text: normalize(raw, sideContext(isos[i], side)),
        captured: {
          globalConfig: captureGlobalConfig(isos[i]),
          managedPort: registrations[i] ? Number(new URL(registrations[i].url).port) || undefined : undefined,
          reachable: ready[i],
          answeredTogether: together.every(Boolean),
        },
      }
    })
  } finally {
    for (let i = 0; i < sides.length; i += 1) {
      await run(sides[i].exe, ["service", "stop"], { cwd: isos[i].project, env: isos[i].env, timeoutMs: 60000 })
      await removeDir(isos[i].dir)
    }
  }
}

// ---------------------------------------------------------------- classification

function firstDifference(a, b) {
  const x = a.split("\n")
  const y = b.split("\n")
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if (x[i] !== y[i]) return `line ${i + 1}\n      stock:   ${JSON.stringify(x[i] ?? "<missing>").slice(0, 220)}\n      patched: ${JSON.stringify(y[i] ?? "<missing>").slice(0, 220)}`
  }
  return "outputs differ"
}

function tokensFor(ids) {
  return ids.flatMap((id) => (BRANDING_TOKENS[id] ?? []).map((token) => ({ ...token, patch: id })))
}

function mapTokens(text, ids) {
  return mapPatchedToStock(text, tokensFor(ids).map((t) => [t.patched, t.stock]))
}

function tokensSeen(patchedText, ids) {
  return [...new Set(tokensFor(ids).filter((t) => (typeof t.patched === "string" ? patchedText.includes(t.patched) : new RegExp(t.patched.source, t.patched.flags.replace("g", "")).test(patchedText))).map((t) => t.patch))]
}

function classify(row, stock, patched, pair) {
  const failures = []
  if (stock.code !== patched.code) failures.push(`exit code differs: stock ${stock.code}, patched ${patched.code}`)
  const tokens = row.tokens ?? []
  // A row's transform removes one documented, structural difference from the patched output before token mapping.
  const patchedText = row.transformPatched ? row.transformPatched(patched.text) : patched.text
  let used = []
  if (row.kind === "same") {
    if (stock.text !== patched.text) failures.push(`output differs: ${firstDifference(stock.text, patched.text)}`)
  } else {
    if (stock.text === patchedText && stock.text !== patched.text) {
      used = tokensSeen(patched.text, tokens)
    } else if (stock.text === patched.text) {
      failures.push(`intended diff (${tokens.join(", ")}) not observed: outputs are identical`)
    } else {
      const mapped = mapTokens(patchedText, tokens)
      if (mapped !== stock.text) failures.push(`unintended diff left after mapping ${tokens.join(", ")}: ${firstDifference(stock.text, mapped)}`)
      used = tokensSeen(patchedText, tokens)
    }
  }
  if (row.check) failures.push(...row.check({ stock, patched, pair }))
  return { failures, tokens: used.length ? used : tokens, observed: stock.text !== patched.text }
}

// ---------------------------------------------------------------- help discovery

async function discoverCommands(exe, cwd, env) {
  const paths = []
  const visit = async (prefix) => {
    const result = await run(exe, [...prefix, "--help"], { cwd, env })
    for (const name of subcommandsOf(combined(result))) {
      const p = [...prefix, name]
      paths.push(p)
      if (p.length < 3) await visit(p)
    }
  }
  await visit([])
  return paths
}

// ---------------------------------------------------------------- main

function makeFixtures(out) {
  const root = path.join(out, "fixtures")
  const builtPluginDir = path.join(root, "built-plugin")
  fs.mkdirSync(path.join(builtPluginDir, "dist", "server"), { recursive: true })
  fs.writeFileSync(
    path.join(builtPluginDir, "package.json"),
    JSON.stringify({ name: "ef-conformance-plugin", version: "0.0.0", private: true, type: "module", main: "./dist/server/index.js" }, null, 2),
  )
  fs.writeFileSync(path.join(builtPluginDir, "dist", "server", "index.js"), 'export default { id: "ef-conformance-plugin", server: async () => ({}) }\n')
  return {
    root,
    builtPluginDir,
    missingPluginDir: path.join(root, "missing-plugin"),
    writeProjectConfig(iso, config) {
      fs.writeFileSync(path.join(iso.project, "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", ...config }, null, 2))
    },
  }
}

function printRow(result) {
  const tag = result.failures.length ? "FAIL" : "PASS"
  const kind = result.kind === "intended" ? `intended ${result.patches.join(",")}` : result.kind
  console.log(`[${tag}] ${kind.padEnd(16)} ${result.id}`)
  for (const failure of result.failures) console.log(`        - ${failure}`)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const out = opts.out ?? path.join(os.tmpdir(), `ef-conformance-${new Date().toISOString().replace(/[:.]/g, "-")}`)
  fs.mkdirSync(out, { recursive: true })
  const base = path.join(out, "iso")
  fs.mkdirSync(base, { recursive: true })

  let stockExe = opts.stockExe
  let patchedExe = opts.patchedExe
  if (opts.build) {
    if (!opts.stockTree || !opts.patchedTree) throw new Error("--build needs --stock-tree and --patched-tree")
    const dist = opts.dist ?? path.join(out, "dist")
    console.log(`building stock   ${opts.stockTree}`)
    stockExe = await buildBinary(opts.stockTree, path.join(dist, "stock"), path.join(out, "build-stock.log"))
    console.log(`building patched ${opts.patchedTree}`)
    patchedExe = await buildBinary(opts.patchedTree, path.join(dist, "patched"), path.join(out, "build-patched.log"))
  }
  if (!stockExe || !patchedExe) throw new Error("need --stock-exe and --patched-exe, or --build with trees")
  for (const exe of [stockExe, patchedExe]) if (!fs.existsSync(exe)) throw new Error(`missing binary ${exe}`)

  const fx = makeFixtures(out)
  const stock = { label: "stock", exe: stockExe, binDir: path.dirname(stockExe), fixturesRoot: fx.root }
  const patched = { label: "patched", exe: patchedExe, binDir: path.dirname(patchedExe), fixturesRoot: fx.root }

  const env = { ...cleanEnv(), OPENCODE_DISABLE_AUTOUPDATE: "1" }
  const scratch = fs.mkdtempSync(path.join(base, "discover-"))
  const stockCommands = await discoverCommands(stockExe, scratch, env)
  const patchedCommands = await discoverCommands(patchedExe, scratch, env)
  fs.rmSync(scratch, { recursive: true, force: true })

  const results = []
  const keep = (id) => !opts.only || id.includes(opts.only)
  const serveCache = {}
  const serveFor = async (side) => {
    if (!serveCache[side.label]) serveCache[side.label] = await serveRun(side, base)
    return serveCache[side.label]
  }

  // Command-set parity: the same subcommands (nested to depth 3) on both builds.
  const sameCommand = (a, b) => a.join(" ") === b.join(" ")
  if (keep("help.command-set")) {
    const onlyStock = stockCommands.filter((p) => !patchedCommands.some((q) => sameCommand(p, q)))
    const onlyPatched = patchedCommands.filter((p) => !stockCommands.some((q) => sameCommand(p, q)))
    const failures = []
    if (onlyStock.length || onlyPatched.length) {
      failures.push(
        `subcommand sets differ: ${onlyStock.map((p) => p.join(" ")).join(", ") || "-"} only in stock; ${onlyPatched.map((p) => p.join(" ")).join(", ") || "-"} only in patched`,
      )
    }
    const result = { id: "help.command-set", group: "--help", title: `same subcommand set (${stockCommands.length} stock, ${patchedCommands.length} patched)`, kind: "same", patches: [], failures, observed: false }
    results.push(result)
    printRow(result)
  }

  // Help rows: one per discovered command plus the root.
  const helpPaths = [[], ...stockCommands]
  for (const commandPath of helpPaths) {
    const id = commandPath.length === 0 ? "help.root" : `help.${commandPath.join(".")}`
    if (!keep(id)) continue
    const row = { id, group: "--help", title: `${commandPath.length ? commandPath.join(" ") : "(root)"} --help`, run: { type: "exec", argv: [...commandPath, "--help"] }, auto: true }
    const s = await execRow(row, stock, base)
    const p = await execRow(row, patched, base)
    let kind = "same"
    let patches = []
    let failures = []
    if (s.code !== p.code) failures.push(`exit code differs: stock ${s.code}, patched ${p.code}`)
    if (s.text !== p.text) {
      const mapped = mapTokens(p.text, HELP_TOKENS)
      if (mapped === s.text) {
        kind = "intended"
        patches = tokensSeen(p.text, HELP_TOKENS)
      } else {
        failures.push(`unintended diff after mapping ${HELP_TOKENS.join(", ")}: ${firstDifference(s.text, mapped)}`)
      }
    }
    results.push({ id, group: row.group, title: row.title, kind, patches, failures, observed: s.text !== p.text })
    printRow(results[results.length - 1])
  }

  // Explicit rows.
  for (const row of explicitRows(fx)) {
    if (!keep(row.id)) continue
    let stockRes
    let patchedRes
    if (row.run.type === "serve") {
      stockRes = await serveFor(stock)
      patchedRes = await serveFor(patched)
    } else if (row.run.type === "concurrent-service") {
      ;[stockRes, patchedRes] = await concurrentServiceRun([stock, patched], row.run.argv, base)
    } else {
      stockRes = await execRow(row, stock, base)
      patchedRes = await execRow(row, patched, base)
    }
    const pair = { differingPointers: [] }
    if (stockRes.openapi && patchedRes.openapi) pair.differingPointers = diffPointers(stockRes.openapi, patchedRes.openapi)
    const verdict = classify({ ...row, kind: row.kind }, stockRes, patchedRes, pair)
    const result = { id: row.id, group: row.group, title: row.title, kind: row.kind, patches: verdict.tokens, failures: verdict.failures, observed: verdict.observed }
    if (row.run.type === "serve") result.differingPointers = pair.differingPointers
    if (row.run.type === "concurrent-service") {
      result.managedServices = {
        stockPort: stockRes.captured.managedPort ?? null,
        patchedPort: patchedRes.captured.managedPort ?? null,
        stockReachable: stockRes.captured.reachable === true,
        patchedReachable: patchedRes.captured.reachable === true,
        answeredTogether: stockRes.captured.answeredTogether === true,
      }
    }
    if (pair.routeCount !== undefined) result.routeCount = pair.routeCount
    if (pair.allowlistedPointers !== undefined) result.allowlistedPointers = pair.allowlistedPointers
    results.push(result)
    printRow(result)
  }

  // Serve rows also need the recorded server output to be compared; they are in the explicit table above.

  const failed = results.filter((r) => r.failures.length)
  const counts = { same: 0, intended: 0, fail: failed.length }
  for (const r of results) if (!r.failures.length) counts[r.kind] += 1
  console.log("")
  console.log(`rows: ${results.length}  same: ${counts.same}  intended: ${counts.intended}  fail: ${counts.fail}`)
  console.log(`stock:   ${stockExe}`)
  console.log(`patched: ${patchedExe}`)
  console.log(`results: ${path.join(out, "results.json")}`)
  await removeDir(base)
  fs.writeFileSync(
    path.join(out, "results.json"),
    JSON.stringify({ stock: stockExe, patched: patchedExe, counts, leftoverDirectories: LEFTOVERS, results }, null, 2) + "\n",
  )
  if (LEFTOVERS.length) console.log(`leftover isolation directories (a process still held them): ${LEFTOVERS.length}`)
  process.exitCode = failed.length ? 1 : 0
}

main().catch((error) => {
  console.error(error?.stack ?? String(error))
  process.exitCode = 2
})
