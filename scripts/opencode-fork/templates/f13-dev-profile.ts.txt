// EF: decisions for the dev launcher's locked-profile path (script/dev.ts), kept apart from dev.ts so they can be
// tested without starting Electron. Reuse needs a live registration: a registered pid that is running and a server
// that answers its info endpoint for that pid, with the registration's credentials. A caller's explicit reuse flags are
// never overwritten.
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

export interface RegisteredService {
  readonly pid: number
  readonly url: string
  /** The registration's private password, when the service requires authentication. */
  readonly password?: string
}

/** The pid, url and password of a registration file, or undefined when the file is missing or unreadable. */
export function readRegisteredService(serviceFile: string): RegisteredService | undefined {
  if (!existsSync(serviceFile)) return undefined
  try {
    const value: unknown = JSON.parse(readFileSync(serviceFile, "utf8"))
    if (typeof value !== "object" || value === null) return undefined
    const { pid, url, password } = value as { pid?: unknown; url?: unknown; password?: unknown }
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || typeof url !== "string") return undefined
    return typeof password === "string" ? { pid, url, password } : { pid, url }
  } catch {
    return undefined
  }
}

/** A wildcard bind is not a client address: the server answers on loopback on the same port. */
export function loopbackURL(raw: string): string {
  return raw.replace("://0.0.0.0", "://127.0.0.1").replace("://[::]", "://[::1]")
}

export interface LiveProbe {
  readonly isPidAlive: (pid: number) => boolean
  /** Resolves true when the registered server answers its info endpoint for the registered pid. */
  readonly answers: (service: RegisteredService) => Promise<boolean>
}

/** Live means the registered pid runs and the registered server answers for that pid. A recycled pid alone is not enough. */
export async function registeredServiceLive(serviceFile: string, probe: LiveProbe): Promise<boolean> {
  const service = readRegisteredService(serviceFile)
  if (service === undefined || !probe.isPidAlive(service.pid)) return false
  return probe.answers(service)
}

/**
 * GET /api/info on the loopback form of the registered url, authenticated with the registration's Basic credentials.
 * Only an answer from the registered pid counts: another server on the same port does not make the service live.
 */
export async function answersInfo(service: RegisteredService, timeoutMs = 1_500): Promise<boolean> {
  try {
    const headers: Record<string, string> =
      service.password === undefined
        ? {}
        : { authorization: "Basic " + Buffer.from(`opencode:${service.password}`).toString("base64") }
    const response = await fetch(new URL("/api/info", loopbackURL(service.url)), {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return false
    const body: unknown = await response.json()
    return typeof body === "object" && body !== null && "pid" in body && body.pid === service.pid
  } catch {
    return false
  }
}

/** The first clone directory under root that no running dev process holds. Two live runs never share one. */
export function pickCloneDir(root: string, slug: string, isLocked: (dir: string) => boolean): string {
  for (let index = 0; index < 32; index += 1) {
    const dir = join(root, index === 0 ? `opencode-desktop-dev-${slug}` : `opencode-desktop-dev-${slug}-${index}`)
    if (!isLocked(dir)) return dir
  }
  throw new Error("no unlocked dev clone directory is available")
}

export interface LockedServiceChoice {
  /** The caller set OPENCODE_DESKTOP_REUSE_SERVER=1 and OPENCODE_DESKTOP_REUSE_SERVICE_FILE explicitly. */
  readonly callerReuse: boolean
  /** The locked profile's registration is live (see registeredServiceLive). */
  readonly live: boolean
  readonly serviceFile: string
  readonly sourceDir: string
}

/** The environment the locked-profile path sets. Nothing is set when the caller's explicit reuse stands. */
export function lockedServiceEnv(choice: LockedServiceChoice): Record<string, string | undefined> {
  if (choice.callerReuse) return {}
  if (choice.live) {
    return {
      XDG_STATE_HOME: choice.sourceDir,
      OPENCODE_DESKTOP_REUSE_SERVICE_FILE: choice.serviceFile,
      OPENCODE_DESKTOP_REUSE_SERVER: "1",
      OPENCODE_DESKTOP_ISOLATED_SERVER: "0",
    }
  }
  // No live service on the locked profile: an isolated one starts in the clone with its own registration.
  return {
    OPENCODE_DESKTOP_REUSE_SERVICE_FILE: undefined,
    OPENCODE_DESKTOP_REUSE_SERVER: "0",
    OPENCODE_DESKTOP_ISOLATED_SERVER: "1",
  }
}

/** Sets each value in process.env, and deletes each key whose value is undefined. */
export function applyEnv(env: Readonly<Record<string, string | undefined>>): void {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}
