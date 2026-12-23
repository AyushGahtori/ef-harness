import { $ } from "bun"
import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
} from "node:fs"
import { constants, homedir, hostname, setPriority, tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { prepareDevElectron } from "./dev-electron"
import { answersInfo, applyEnv, lockedServiceEnv, pickCloneDir, registeredServiceLive } from "./dev-profile"
import { downloadCliToResources, windowsify } from "./utils"
import { electronArgsForFolder } from "./dev-open-folder"

type ServerSource = { type: "build" } | { type: "download"; version: string }

type DevOptions = { server: ServerSource; electron: string[] }

async function main() {
  process.env.OPENCODE_CHANNEL = "local"
  // EF: the built EF plugin in the sibling EF Harness repo, and a dev-only harnessd pipe and profile.
  process.env.EF_HARNESS_PLUGIN_DIR ??= join(import.meta.dirname, "../../../../ef-harness/apps/opencode-plugin")
  process.env.EF_HARNESS_PROFILE ??= join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "EFHarness-dev")
  // EF: the backend's pipe rule: a name with letters outside ASCII also carries a hash of the real name.
  const efUser = userInfo().username
  const efHash = [...efUser].reduce((hash, letter) => Math.imul(hash ^ letter.charCodeAt(0), 0x01000193) >>> 0, 0x811c9dc5)
  const efSuffix = /[^\x00-\x7f]/.test(efUser) ? "-" + efHash.toString(16).padStart(8, "0") : ""
  process.env.EF_HARNESS_PIPE ??= process.platform === "win32"
    ? "\\\\.\\pipe\\efharness-dev-" + (efUser.replace(/[^A-Za-z0-9._-]/g, "_") || "user") + efSuffix
    : join(process.env.EF_HARNESS_PROFILE, "harnessd.sock")
  process.env.OPENCODE_VERSION ??= `2.0.0-local-${Date.now()}`
  process.env.OPENCODE_DISABLE_CHANNEL_DB = "0"
  const options = selectOptions()

  if (options.server.type === "build") process.env.OPENCODE_DESKTOP_SERVER_CHANNEL = "local"
  process.env.OPENCODE_DESKTOP_ISOLATED_SERVER ??= "1"
  // The desktop launches the CLI with this bun, which a GUI launch may not find on PATH.
  process.env.BUN_EXE ??= process.execPath
  const plugin = process.env.EF_HARNESS_PLUGIN_DIR ?? ""
  if (!existsSync(join(plugin, "package.json")) || !existsSync(join(plugin, "dist", "server", "index.js")))
    console.warn("EF plugin is not built (package.json and dist/server/index.js are required); the background service starts without EF")
  await cloneLockedDevProfile()
  await prepareDesktop()
  await prepareDevServer(options.server)
  await startDesktop(options.electron)
}

async function prepareDesktop() {
  await Promise.all([
    $`bun run install-electron`,
    $`bun ./script/copy-icons.ts ${process.env.OPENCODE_CHANNEL ?? "dev"}`,
  ])

  if (process.platform === "darwin") process.env.ELECTRON_EXEC_PATH = await prepareDevElectron()
}

function selectOptions(): DevOptions {
  const args = process.argv.slice(2)
  const build = args.indexOf("--build-server")
  const download = args.indexOf("--download-server")

  if (build >= 0 && download >= 0) {
    throw new Error("--build-server and --download-server cannot be used together")
  }

  if (download >= 0 && !args[download + 1]) throw new Error("--download-server requires a version")
  const consumed = new Set([build, download, download >= 0 ? download + 1 : -1])

  return {
    server: download >= 0 ? { type: "download", version: args[download + 1] } : { type: "build" },
    electron: args.filter((_, index) => !consumed.has(index)),
  }
}

async function prepareDevServer(source: ServerSource) {
  // F26: a prebuilt CLI (resources/ef-cli-dev.exe, see bin/ef.mjs) needs neither the source CLI nor the web UI build.
  if (process.env.OPENCODE_DESKTOP_PREBUILT_CLI === "1") return
  if (process.env.OPENCODE_DESKTOP_REUSE_SERVER !== "1") return prepareServer(source)

  if (source.type === "download") {
    return downloadCliToResources(source.version, windowsify("resources/ef-cli-dev"))
  }

  process.env.OPENCODE_DESKTOP_CLI_DEV = join(import.meta.dirname, "../../cli")
}

async function prepareServer(source: ServerSource) {
  if (source.type === "download")
    return downloadCliToResources(source.version, windowsify("resources/ef-cli-dev"))
  buildWebUi()
  process.env.OPENCODE_DESKTOP_CLI_DEV = join(import.meta.dirname, "../../cli")

  if (process.platform !== "win32") return
  process.env.OPENCODE_DESKTOP_WSL_CLI_BUILD = join(import.meta.dirname, "../../cli/script/build.ts")
  process.env.OPENCODE_DESKTOP_WSL_CLI_OUTPUT = join(import.meta.dirname, "../resources/ef-cli-wsl")
}

// The source CLI serves packages/app/dist only to paired devices, and nothing on the way to the
// desktop window reads it, so it builds alongside startup instead of before it. Idle priority also
// lowers its disk and memory priority on Windows; below-normal still delayed the window by seconds.
function buildWebUi() {
  const started = performance.now()

  const build = Bun.spawn([process.env.BUN_EXE || "bun", "run", "build"], {
    cwd: join(import.meta.dirname, "../../app"),
    env: { ...process.env, VITE_OPENCODE_SERVER_MODE: "origin" },
    stdio: ["ignore", "ignore", "ignore"],
  })

  setPriority(build.pid, constants.priority.PRIORITY_LOW)
  build.unref()
  void build.exited.then((code) =>
    console.log(
      code === 0
        ? `Built the pairing web UI in ${((performance.now() - started) / 1000).toFixed(1)} s`
        : `Pairing web UI build failed with code ${code}; run 'bun run --cwd packages/app build' to see why`,
    ),
  )
}

function defaultDevUserData() {
  if (process.platform === "win32") {
    return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "com.efharness.desktop.dev")
  }

  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "com.efharness.desktop.dev")
  }

  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "com.efharness.desktop.dev")
}

function isPidAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false

  try {
    process.kill(pid, 0)

    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

function isProfileLocked(userData: string) {
  if (process.platform === "win32") {
    const lockfile = join(userData, "lockfile")

    if (!existsSync(lockfile)) return false

    try {
      const fd = openSync(lockfile, "r+")
      closeSync(fd)

      return false
    } catch {
      return true
    }
  }

  // On macOS and Linux, Chromium's SingletonLock is a dangling symlink targeting `<hostname>-<pid>`.
  const singleton = join(userData, "SingletonLock")
  let target: string

  try {
    target = readlinkSync(singleton)
  } catch {
    return false
  }

  const dash = target.lastIndexOf("-")

  if (dash <= 0) return true
  const lockHost = target.slice(0, dash)
  const pid = Number(target.slice(dash + 1))

  if (lockHost && lockHost !== hostname()) return true

  return isPidAlive(pid)
}

// When OpenCode Dev is already running, snapshot only its small desktop profile (`drafts.sqlite` + window state)
// into a per-worktree temp userData dir while sharing the main OpenCode database (`~/.local/share/opencode`) in place.
async function cloneLockedDevProfile() {
  if (process.env.OPENCODE_DESKTOP_USER_DATA || process.env.OPENCODE_DESKTOP_TEST_ROOT) return
  const sourceDir = defaultDevUserData()

  if (!isProfileLocked(sourceDir)) return
  const slug = createHash("sha1").update(import.meta.dirname).digest("hex").slice(0, 8)
  const cloneDir = pickCloneDir(tmpdir(), slug, isProfileLocked)
  mkdirSync(cloneDir, { recursive: true })

  const sourceDb = join(sourceDir, "drafts.sqlite")
  const cloneDb = join(cloneDir, "drafts.sqlite")

  if (existsSync(sourceDb)) {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${cloneDb}${suffix}`, { force: true })
    const db = new Database(sourceDb, { readonly: true })
    db.exec(`VACUUM INTO ${JSON.stringify(cloneDb.replaceAll("\\", "/"))}`)
    db.close()
  }

  for (const entry of readdirSync(sourceDir)) {
    if (
      entry === "opencode.settings" ||
      entry === "Local State" ||
      entry === "Preferences" ||
      entry.startsWith("window-state-")
    ) {
      copyFileSync(join(sourceDir, entry), join(cloneDir, entry))
    }
  }

  const isolatedServiceFile = join(sourceDir, "ef-harness", "service-local.json")

  process.env.OPENCODE_DESKTOP_USER_DATA = cloneDir
  // EF: a caller's explicit reuse (flags and service file) is never overwritten. Otherwise reuse needs a registration
  // whose pid runs and whose server answers, and the decision is pure (dev-profile.ts) so it is unit tested.
  const callerReuse =
    process.env.OPENCODE_DESKTOP_REUSE_SERVER === "1" && Boolean(process.env.OPENCODE_DESKTOP_REUSE_SERVICE_FILE)
  const live = callerReuse ? false : await registeredServiceLive(isolatedServiceFile, { isPidAlive, answers: answersInfo })
  applyEnv(lockedServiceEnv({ callerReuse, live, serviceFile: isolatedServiceFile, sourceDir }))
  process.env.OPENCODE_DESKTOP_REMOTE_DEBUGGING_PORT ??= "0"
  console.log(`EF Harness Dev is already running; cloned UI state into ${cloneDir}; ${process.env.OPENCODE_DESKTOP_REUSE_SERVER === "1" ? "reusing its live background server" : "starting its own background server"}`)
}

async function startDesktop(args: string[]) {
  // F28: `ef <dir>` hands its folder over in OPENCODE_DESKTOP_OPEN_FOLDER. electron-vite reads a positional argument as
  // the project root, so the folder reaches Electron through ELECTRON_CLI_ARGS (electron-vite appends it to argv).
  const openFolder = electronArgsForFolder(process.env)
  if (openFolder) process.env.ELECTRON_CLI_ARGS = openFolder
  // Bun's implicit spawn environment omits values set during preparation.
  // EF: the app starts from the out/ build when there is one; the dev server compiles each file when it is first asked
  // for, which made every launch slow. A change to app source needs `bun x electron-vite build`
  // (OPENCODE_CHANNEL=local) to show, or EF_DESKTOP_DEV=1 to run the dev server.
  const built = process.env.EF_DESKTOP_DEV !== "1" && existsSync(join(import.meta.dirname, "../out/renderer/index.html"))
  const command = built ? ["preview", "--skipBuild"] : ["dev"]
  process.exitCode = await Bun.spawn(
    ["node", fileURLToPath(new URL("../bin/electron-vite.js", import.meta.resolve("electron-vite"))), ...command, ...args],
    { env: process.env, stdio: ["inherit", "inherit", "inherit"] },
  ).exited
}

await main()
