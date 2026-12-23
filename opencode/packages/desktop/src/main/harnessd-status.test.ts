import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  activeProjectIds,
  callHarnessd,
  pauseActiveProjects,
  summarizeBackend,
  type HarnessdLocation,
} from "./harnessd-status"

const TOKEN = "0123456789abcdef0123456789abcdef"
const dirs: string[] = []

interface Call {
  readonly method: string
  readonly params: Record<string, unknown>
}

interface Double {
  readonly location: HarnessdLocation
  readonly calls: Call[]
  readonly close: () => Promise<void>
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function frame(id: number, body: { result?: unknown; error?: { code: number; message: string } }): Buffer {
  const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, ...body }), "utf8")
  const header = Buffer.alloc(5)
  header.writeUInt32BE(payload.byteLength, 0)
  header.writeUInt8(0, 4)
  return Buffer.concat([header, payload])
}

/**
 * A harnessd double on a real named pipe (a Unix socket path off Windows). It speaks the wire protocol the tray client
 * uses: a uint32BE payload length, a uint8 channel (0 = JSON-RPC), and JSON-RPC. session.hello must carry the session
 * token before any request is answered, and every request is recorded.
 */
async function startHarnessdDouble(
  handlers: Record<string, (params: Record<string, unknown>) => unknown>,
): Promise<Double> {
  const dir = mkdtempSync(join(tmpdir(), "ef-harnessd-double-"))
  dirs.push(dir)
  const tokenPath = join(dir, "session.token")
  writeFileSync(tokenPath, TOKEN + "\n")
  const pipePath =
    process.platform === "win32" ? "\\\\.\\pipe\\efharness-test-" + crypto.randomUUID() : join(dir, "harnessd.sock")
  const calls: Call[] = []
  const sockets = new Set<net.Socket>()

  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    let buffered = Buffer.alloc(0)
    let authorized = false
    socket.on("data", (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      while (buffered.byteLength >= 5) {
        const length = buffered.readUInt32BE(0)
        if (buffered.byteLength < 5 + length) return
        const channel = buffered.readUInt8(4)
        const payload = buffered.subarray(5, 5 + length).toString("utf8")
        buffered = buffered.subarray(5 + length)
        if (channel !== 0) continue
        const message = JSON.parse(payload) as { id: number; method: string; params: Record<string, unknown> }
        if (!authorized) {
          if (message.method !== "session.hello" || message.params.token !== TOKEN) {
            socket.end(frame(message.id, { error: { code: -32001, message: "unauthorized" } }))
            return
          }
          authorized = true
          socket.write(frame(message.id, { result: { ok: true } }))
          continue
        }
        calls.push({ method: message.method, params: message.params })
        const handler = handlers[message.method]
        if (handler === undefined) {
          socket.write(frame(message.id, { error: { code: -32601, message: "method not found: " + message.method } }))
          continue
        }
        try {
          socket.write(frame(message.id, { result: handler(message.params) }))
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error)
          socket.write(frame(message.id, { error: { code: -32000, message: text } }))
        }
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(pipePath, resolve))

  return {
    location: { pipePath, tokenPath },
    calls,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

const rows = [
  { projectId: "p-building", title: "Alpha", building: true, workers: 2 },
  { projectId: "p-idle", title: "Beta", building: false, workers: 0 },
  { projectId: "p-workers", title: "Gamma", building: false, workers: 1 },
]

describe("pauseActiveProjects over a protocol-real harnessd double", () => {
  test("pauses each project with a build or a worker through build.pauseProject, and no others", async () => {
    const double = await startHarnessdDouble({
      "projects.summary": () => ({ projects: rows }),
      "build.pauseProject": (params) => ({ paused: true, projectId: params.projectId, state: "PAUSED" }),
    })
    try {
      expect(await pauseActiveProjects(double.location)).toEqual(["p-building", "p-workers"])
      expect(double.calls.filter((call) => call.method === "build.pauseProject").map((call) => call.params)).toEqual([
        { projectId: "p-building" },
        { projectId: "p-workers" },
      ])
      expect(double.calls.some((call) => call.method === "build.pauseAll")).toBe(false)
    } finally {
      await double.close()
    }
  })

  test("a refused project does not stop the others, and the rejection names it", async () => {
    const double = await startHarnessdDouble({
      "projects.summary": () => ({ projects: rows }),
      "build.pauseProject": (params) => {
        if (params.projectId === "p-building") throw new Error("coordinator busy")
        return { paused: true, projectId: params.projectId, state: "PAUSED" }
      },
    })
    try {
      await expect(pauseActiveProjects(double.location)).rejects.toThrow(
        "harnessd refused to pause: p-building (build.pauseProject failed: coordinator busy)",
      )
      expect(double.calls.filter((call) => call.method === "build.pauseProject").map((call) => call.params.projectId)).toEqual(
        ["p-building", "p-workers"],
      )
    } finally {
      await double.close()
    }
  })

  test("pauses nothing when no project is active", async () => {
    const double = await startHarnessdDouble({
      "projects.summary": () => ({ projects: [rows[1]] }),
      "build.pauseProject": () => ({ paused: true, state: "PAUSED" }),
    })
    try {
      expect(await pauseActiveProjects(double.location)).toEqual([])
      expect(double.calls.some((call) => call.method === "build.pauseProject")).toBe(false)
    } finally {
      await double.close()
    }
  })

  test("rejects when no harnessd answers on the pipe", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ef-harnessd-absent-"))
    dirs.push(dir)
    const tokenPath = join(dir, "session.token")
    writeFileSync(tokenPath, TOKEN + "\n")
    await expect(pauseActiveProjects({ pipePath: join(dir, "absent.sock"), tokenPath })).rejects.toThrow()
  })

  test("a wrong session token is refused at session.hello", async () => {
    const double = await startHarnessdDouble({ "projects.summary": () => ({ projects: rows }) })
    const dir = mkdtempSync(join(tmpdir(), "ef-harnessd-token-"))
    dirs.push(dir)
    const wrongToken = join(dir, "session.token")
    writeFileSync(wrongToken, "ffffffffffffffffffffffffffffffff\n")
    try {
      await expect(callHarnessd({ pipePath: double.location.pipePath, tokenPath: wrongToken }, "projects.summary", {})).rejects.toThrow(
        "session.hello failed",
      )
    } finally {
      await double.close()
    }
  })
})

describe("active project selection", () => {
  test("keeps rows with a string projectId that build or have workers, and skips the rest", () => {
    expect(
      activeProjectIds({
        projects: [
          { projectId: "a", building: true, workers: 0 },
          { projectId: "b", building: false, workers: 3 },
          { projectId: "c", building: false, workers: 0 },
          { building: true, workers: 1 },
          { projectId: 7, building: true, workers: 1 },
        ],
      }),
    ).toEqual(["a", "b"])
  })

  test("the tray status counts the same active work the pause acts on", () => {
    const snapshot = summarizeBackend({ projects: rows })
    expect(snapshot.building).toBe(true)
    expect(snapshot.activeWorkers).toBe(3)
  })
})
