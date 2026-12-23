// F11: harnessd's live build state for the EF Harness tray. This file does not import Electron, so the tray and a
// live probe run the same code. It is a standalone JSON-RPC client over harnessd's named pipe, speaking the wire
// protocol of packages/ipc (NamedPipeClient): each frame is a uint32BE payload length, a uint8 channel (0 = JSON-RPC)
// and the payload. Every call opens one session: session.hello with the session token, then the request. The pipe and
// the token follow apps/opencode-plugin/src/server/config.ts; EF_HARNESS_PIPE and EF_HARNESS_PROFILE win when set.
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"

const JSON_RPC_CHANNEL = 0
const PROTOCOL = "1.1"
const CLIENT_NAME = "ef-harness-tray"
const CLIENT_VERSION = "0.0.0"
const CALL_TIMEOUT_MS = 3_000
const MAX_FRAME_BYTES = 4_194_304
const HELLO_ID = 1
const CALL_ID = 2
const POLL_MS = 2_000

export interface HarnessdLocation {
  readonly pipePath: string
  readonly tokenPath: string
}

export interface BackendSnapshot {
  /** "online" once harnessd answered projects.summary; "offline" when it could not be reached. */
  readonly state: "online" | "offline"
  /** A build is running in some open project, or a worker is active. */
  readonly building: boolean
  /** Workers with a live session across every open project. */
  readonly activeWorkers: number
  /** Things waiting on the person: open questions, plans to approve, paused builds. */
  readonly needsYou: number
  /** Title of the first project that is building, or "". */
  readonly projectName: string
  /** Why the backend is offline (empty when online). */
  readonly reason: string
}

export const OFFLINE_NOT_CHECKED: BackendSnapshot = {
  state: "offline",
  building: false,
  activeWorkers: 0,
  needsYou: 0,
  projectName: "",
  reason: "harnessd has not answered yet",
}

export function harnessdLocation(env: NodeJS.ProcessEnv = process.env): HarnessdLocation {
  const profile = nonEmpty(env.EF_HARNESS_PROFILE) ?? defaultProfile(env)
  const pipePath = nonEmpty(env.EF_HARNESS_PIPE) ?? defaultPipe(profile)
  return { pipePath, tokenPath: path.join(profile, "session.token") }
}

function defaultProfile(env: NodeJS.ProcessEnv): string {
  if (process.platform === "win32") {
    return path.join(nonEmpty(env.LOCALAPPDATA) ?? path.join(os.homedir(), "AppData", "Local"), "EFHarness")
  }
  return path.join(nonEmpty(env.XDG_DATA_HOME) ?? path.join(os.homedir(), ".local", "share"), "EFHarness")
}

function defaultPipe(profile: string): string {
  if (process.platform === "win32") return "\\\\.\\pipe\\efharness-" + sanitize(os.userInfo().username)
  return path.join(profile, "harnessd.sock")
}

// The same rule as the backend (packages/ipc pipe-rule.mjs): a name with letters outside ASCII also carries a hash of
// the real name, so two such users never share a pipe.
function sanitize(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, "_")
  if (cleaned.length === 0) return "user"
  if (!/[^\u0000-\u007f]/.test(name)) return cleaned
  let hash = 0x811c9dc5
  for (let i = 0; i < name.length; i += 1) hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193) >>> 0
  return cleaned + "-" + hash.toString(16).padStart(8, "0")
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined
}

function frame(payload: string): Buffer {
  const body = Buffer.from(payload, "utf8")
  const header = Buffer.alloc(5)
  header.writeUInt32BE(body.byteLength, 0)
  header.writeUInt8(JSON_RPC_CHANNEL, 4)
  return Buffer.concat([header, body])
}

function rpcFailure(method: string, error: unknown): Error {
  const message =
    typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
      ? error.message
      : "harnessd error"
  return new Error(method + " failed: " + message)
}

/** One session: connect, session.hello with the token, then one request. Resolves with the JSON-RPC result. */
export function callHarnessd(
  location: HarnessdLocation,
  method: string,
  params: Record<string, unknown>,
  opId?: string,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const token = fs.readFileSync(location.tokenPath, "utf8").trim().toLowerCase()
    const socket = net.createConnection(location.pipePath)
    let buffered = Buffer.alloc(0)
    const settle = (error: Error | null, value?: unknown): void => {
      clearTimeout(timer)
      socket.destroy()
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => settle(new Error(method + " timed out")), CALL_TIMEOUT_MS)
    socket.on("connect", () => {
      const hello = {
        jsonrpc: "2.0",
        id: HELLO_ID,
        method: "session.hello",
        params: { token, protocol: PROTOCOL, client: { name: CLIENT_NAME, version: CLIENT_VERSION } },
      }
      socket.write(frame(JSON.stringify(hello)))
    })
    socket.on("data", (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      while (buffered.byteLength >= 5) {
        const length = buffered.readUInt32BE(0)
        if (length > MAX_FRAME_BYTES) return settle(new Error("harnessd sent an oversized frame"))
        if (buffered.byteLength < 5 + length) return
        const channel = buffered.readUInt8(4)
        const payload = buffered.subarray(5, 5 + length).toString("utf8")
        buffered = buffered.subarray(5 + length)
        if (channel !== JSON_RPC_CHANNEL) continue
        let message: { id?: unknown; result?: unknown; error?: unknown }
        try {
          message = JSON.parse(payload) as typeof message
        } catch (error) {
          return settle(error instanceof Error ? error : new Error(String(error)))
        }
        if (message.id === HELLO_ID) {
          if (message.error) return settle(rpcFailure("session.hello", message.error))
          const request = { jsonrpc: "2.0", id: CALL_ID, method, params: opId === undefined ? params : { ...params, op_id: opId } }
          socket.write(frame(JSON.stringify(opId === undefined ? request : { ...request, op_id: opId })))
        } else if (message.id === CALL_ID) {
          if (message.error) return settle(rpcFailure(method, message.error))
          return settle(null, message.result)
        }
      }
    })
    socket.on("error", (error: Error) => settle(error))
    socket.on("close", () => settle(new Error("harnessd closed the connection")))
  })
}

type ProjectRow = Record<string, unknown>

function projectRows(response: unknown): ProjectRow[] {
  if (typeof response !== "object" || response === null) return []
  const projects = (response as { projects?: unknown }).projects
  if (!Array.isArray(projects)) return []
  return projects.filter((row): row is ProjectRow => typeof row === "object" && row !== null)
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

/** Maps harnessd's projects.summary answer to the tray's view. Missing fields count as zero or empty. */
export function summarizeBackend(response: unknown): BackendSnapshot {
  const rows = projectRows(response)
  const building = rows.filter((row) => row.building === true)
  const activeWorkers = rows.reduce((sum, row) => sum + numberOr(row.workers, 0), 0)
  const needsYou = rows.reduce((sum, row) => sum + numberOr(row.needsYou, 0), 0)
  const first = building[0]
  return {
    state: "online",
    building: building.length > 0 || activeWorkers > 0,
    activeWorkers,
    needsYou,
    projectName: first && typeof first.title === "string" ? first.title : "",
    reason: "",
  }
}

/** The ids of the projects with a build or a worker running. Rows without a string projectId are skipped. */
export function activeProjectIds(response: unknown): string[] {
  return projectRows(response)
    .filter((row) => typeof row.projectId === "string" && (row.building === true || numberOr(row.workers, 0) > 0))
    .map((row) => row.projectId as string)
}

/**
 * Pauses each active project with build.pauseProject, one project at a time, and returns the ids it paused. A project
 * that refuses does not stop the others: every project is tried, then the call rejects naming each one that failed.
 */
export async function pauseActiveProjects(location: HarnessdLocation): Promise<string[]> {
  const projectIds = activeProjectIds(await callHarnessd(location, "projects.summary", {}))
  const failures: string[] = []
  for (const projectId of projectIds) {
    try {
      await callHarnessd(location, "build.pauseProject", { projectId })
    } catch (error) {
      failures.push(projectId + " (" + (error instanceof Error ? error.message : String(error)) + ")")
    }
  }
  if (failures.length > 0) throw new Error("harnessd refused to pause: " + failures.join("; "))
  return projectIds
}

export interface HarnessdMonitor {
  readonly snapshot: () => BackendSnapshot
  /** Pauses each active project with build.pauseProject. Rejects when harnessd cannot be reached or refuses. */
  readonly pauseAll: () => Promise<void>
  readonly stop: () => void
}

/** Polls harnessd every POLL_MS and reports each change through onChange. Never throws into the caller. */
export function startHarnessdMonitor(options: { readonly location: HarnessdLocation; readonly onChange: () => void }): HarnessdMonitor {
  let current: BackendSnapshot = OFFLINE_NOT_CHECKED
  let polling = false
  const poll = async (): Promise<void> => {
    if (polling) return
    polling = true
    const next = await callHarnessd(options.location, "projects.summary", {}).then(summarizeBackend, (error: unknown) => ({
      ...OFFLINE_NOT_CHECKED,
      reason: error instanceof Error ? error.message : String(error),
    }))
    polling = false
    if (JSON.stringify(next) === JSON.stringify(current)) return
    current = next
    options.onChange()
  }
  const timer = setInterval(() => void poll(), POLL_MS)
  void poll()
  return {
    snapshot: () => current,
    pauseAll: async () => {
      await pauseActiveProjects(options.location)
      void poll()
    },
    stop: () => clearInterval(timer),
  }
}

const KEEP_AWAKE_POLL_MS = 10_000

/** Electron's powerSaveBlocker, as far as it is used here. */
export interface SleepBlocker {
  readonly start: (type: "prevent-app-suspension") => number
  readonly stop: (id: number) => unknown
}

/** A build or planning that is running in some project. */
export function workRunning(response: unknown): boolean {
  return projectRows(response).some((row) => row.building === true || row.planning === true || numberOr(row.workers, 0) > 0)
}

/**
 * Keeps the PC from going to sleep while harnessd is building or planning. A backend that does not answer is not
 * working, so the PC may sleep again. `tick` runs one check; `stop` ends the polling and lets go.
 */
export function createKeepAwake(read: () => Promise<unknown>, blocker: SleepBlocker) {
  let held: number | null = null
  let stopped = false
  const set = (wanted: boolean) => {
    if (wanted && held === null) held = blocker.start("prevent-app-suspension")
    else if (!wanted && held !== null) {
      blocker.stop(held)
      held = null
    }
  }
  const tick = async () => {
    const running = await read().then(workRunning, () => false)
    if (!stopped) set(running)
  }
  const timer = setInterval(() => void tick(), KEEP_AWAKE_POLL_MS)
  return {
    tick,
    stop: () => {
      stopped = true
      clearInterval(timer)
      set(false)
    },
  }
}
