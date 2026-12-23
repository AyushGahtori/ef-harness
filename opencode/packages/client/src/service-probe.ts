import { readFile, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import type { DiscoverOptions, Endpoint, Info } from "./service.js"
import { defaultEnsureTiming } from "./service-timing.js"
import { matchesVersion } from "./service-version.js"

// Shared by the Effect and Promise clients. Keep this module free of Effect so the
// Promise client never loads the Effect runtime.

export type LocalService = {
  readonly info: Info
  readonly endpoint: Endpoint
  readonly version?: string
  readonly state: "ready" | "waiting" | "failed"
  readonly compatible: boolean
}

/**
 * What `ensure()` does with a registered service that answered: return it, keep polling while
 * it starts, replace it because its version does not meet the requirement, or fail.
 */
export function decide(service: LocalService, options: DiscoverOptions) {
  if (!matchesVersion(service.version, options))
    return { _tag: "replace", pty: service.state === "ready" ? "handoff" : "clear" } as const
  if (!service.compatible)
    return fail(
      "Background service uses an incompatible health protocol. Update this client or explicitly restart the service.",
    )
  if (service.state === "ready") return { _tag: "reuse" } as const
  if (service.state === "failed") return fail("Background service failed to start")
  return { _tag: "wait" } as const
}

function fail(message: string) {
  return { _tag: "fail" as const, error: new Error(message) }
}

/**
 * The default registration file. An empty `XDG_STATE_HOME` means unset, matching the XDG
 * specification and `roots()` in `packages/util/src/global-roots.ts`, so the client and server
 * always resolve the same registration path.
 */
export function fallback() {
  return join(process.env["XDG_STATE_HOME"] || join(homedir(), ".local", "state"), "ef-harness", "service.json")
}

/**
 * A wildcard bind is listened on, not a client address. Clients use loopback on the same port.
 */
export function connectableURL(raw: string) {
  // F23: a registration without a string url names no address; probeResult treats it as not registered.
  if (typeof raw !== "string") return ""
  if (!raw.includes("://0.0.0.0") && !raw.includes("://[::]")) return raw
  return raw.replace("://0.0.0.0", "://127.0.0.1").replace("://[::]", "://[::1]")
}

/** One registration pass: the registration read from disk and what its owner answered. */
export type Registration = {
  readonly info: Info | undefined
  readonly service: LocalService | undefined
  readonly timedOut: boolean
  // Set when the URL answers as another process: the registered pid is not the one serving it.
  readonly foreign?: boolean
}

// The first line of a startup timeout keeps its exact text: the desktop retries on it (cli-version.ts). The lines after
// it say what the attempts did and what the last probe saw. The Promise and Effect clients share this message.
export function timeoutError(attempts: readonly string[], probe: string) {
  const lines = ["Timed out waiting for the background service to start", `Last probe: ${probe}`]
  lines.push(attempts.length > 0 ? "Startup attempts:" : "Startup attempts: none started", ...attempts)
  return new Error(lines.join("\n"))
}

/** What the last registration probe saw, in words for the timeout message. */
export function describeProbe(file: string, registration: Registration) {
  if (registration.info === undefined) return `no registration at ${file}`
  const url = registration.info.url
  if (registration.service === undefined)
    return registration.timedOut
      ? `registered at ${url}, but /api/info did not answer before the request timeout`
      : `registered at ${url}, but /api/info did not match this instance (fetch error, pid or version mismatch)`
  const compatible = registration.service.compatible ? "" : " (incompatible)"
  return `registered at ${url}, /api/info ${registration.service.state}${compatible}`
}

/** Whether a process is running. EPERM means it runs under another user. */
export function processAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string }).code === "EPERM"
  }
}

/**
 * A registration is stale when its owner is not running, or when a live owner answers as another process (its URL is served by
 * a different pid). An owner whose answer is unreadable or slow is not stale: the ensure loop handles it, and counts a slow owner
 * as unresponsive, so a service that is still starting is not evicted.
 */
export function staleRegistration(registration: Registration, alive: (pid: number) => boolean = processAlive) {
  const info = registration.info
  if (info === undefined) return false
  if (!alive(info.pid)) return true
  return registration.foreign === true
}

/**
 * Removes the registration when it still names `info`. The PTY handoff sidecar stays: the next service completes it.
 */
export async function evictStale(info: Info, file: string) {
  const text = await readFile(file, "utf8").catch(() => undefined)
  if (text === undefined) return
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return
  }
  // F23: a file that is not a registration names no service, so there is nothing to evict.
  const current = registrationInfo(parsed)
  if (current === undefined || !same(current, info)) return
  await rm(file, { force: true })
}

/**
 * F23: a registration file must describe a service. A file that is not JSON, or lacks a string url or a positive
 * integer pid, is not a registration: the caller sees no service yet and keeps polling. The CLI's own config record
 * and a partial write both fail this check, so a bad file never reaches connectableURL.
 */
export function registrationInfo(value: unknown): Info | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.url !== "string") return undefined
  if (typeof record.pid !== "number" || !Number.isInteger(record.pid) || record.pid <= 0) return undefined
  for (const key of ["id", "version", "password"]) {
    if (record[key] !== undefined && typeof record[key] !== "string") return undefined
  }
  return value as Info
}

/** Whether two registrations describe the same service instance. */
export function same(left: Info, right: Info) {
  return left.id === right.id && left.version === right.version && left.url === right.url && left.pid === right.pid
}

/** Ask a registered owner for its health and classify the answer. */
export async function probeResult(info: Info, timeout = defaultEnsureTiming.requestTimeout) {
  // F23: a registration whose url is not a string names no service yet.
  if (typeof info.url !== "string") return { service: undefined, timedOut: false }
  const endpoint = {
    url: connectableURL(info.url),
    auth: info.password === undefined ? undefined : { type: "basic", username: "opencode", password: info.password },
  } satisfies Endpoint
  const signal = AbortSignal.timeout(timeout)
  const result = await fetch(new URL("/api/info", connectableURL(info.url)), { headers: headers(endpoint), signal })
    .then(async (response) => ({
      response,
      body: response.status === 404 ? undefined : ((await response.json()) as unknown),
    }))
    .catch(() => undefined)
  if (result === undefined) return { service: undefined, timedOut: signal.aborted }
  const response = result.response
  // A missing health endpoint identifies protocol incompatibility, not an older
  // version. Only an unmet version requirement lets ensure replace this owner.
  if (response.status === 404)
    return {
      service: {
        info,
        endpoint,
        version: info.version,
        state: "ready",
        compatible: false,
      } satisfies LocalService,
      timedOut: false,
    }
  const serverInfo = decodeInfo(result.body)
  if (serverInfo === undefined) return { service: undefined, timedOut: false }
  if (serverInfo.pid !== info.pid) return { service: undefined, timedOut: false, foreign: true }
  if (info.version !== undefined && serverInfo.version !== info.version) return { service: undefined, timedOut: false }
  return {
    service: {
      info,
      endpoint,
      version: serverInfo.version,
      state: response.ok ? "ready" : response.status === 500 ? "failed" : "waiting",
      compatible: true,
    } satisfies LocalService,
    timedOut: false,
  }
}

/** Create HTTP authentication headers for a service endpoint. */
export function headers(endpoint: Endpoint) {
  if (endpoint.auth === undefined) return undefined
  return {
    authorization: "Basic " + Buffer.from(endpoint.auth.username + ":" + endpoint.auth.password).toString("base64"),
  }
}

function decodeInfo(input: unknown) {
  if (typeof input !== "object" || input === null) return
  if (!("version" in input) || typeof input.version !== "string") return
  if (!("pid" in input) || typeof input.pid !== "number" || !Number.isInteger(input.pid) || input.pid < 0) return
  return { version: input.version, pid: input.pid }
}
