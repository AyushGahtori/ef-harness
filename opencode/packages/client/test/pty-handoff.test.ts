import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PtyHandoff } from "../src/pty-handoff"
import type { Info } from "../src/service"

const HANDOFF_PATH = "/api/experimental/persistent-pty/handoff"
const SHUTDOWN_PATH = "/api/experimental/persistent-pty/shutdown"
const dirs: string[] = []

interface Hit {
  readonly path: string
  readonly authorization: string | null
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A loopback owner that answers the persistent-pty routes. The handoff answer is chosen per test. */
function startOwner(handoff: () => unknown) {
  const hits: Hit[] = []
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      hits.push({ path, authorization: request.headers.get("authorization") })
      if (path === HANDOFF_PATH) return Response.json(handoff())
      if (path === SHUTDOWN_PATH) return Response.json({ ok: true })
      return new Response("not found", { status: 404 })
    },
  })
  return { hits, port: server.port, stop: () => server.stop(true) }
}

function handoffBody(expiresAt = Date.now() + 60_000) {
  return { handoff: { directory: "/work/app", instanceID: "instance-1", ticket: "ticket-abc", expiresAt } }
}

function registrationFile() {
  const dir = mkdtempSync(join(tmpdir(), "ef-pty-handoff-"))
  dirs.push(dir)
  return join(dir, "service.json")
}

function sidecar(file: string) {
  return JSON.parse(readFileSync(file + ".pty-handoff", "utf8")) as {
    readonly source: { readonly url: string }
    readonly handoff: { readonly ticket: string } | null
    readonly expiresAt: number
  }
}

describe("PtyHandoff.prepare", () => {
  test("publishes the ticket for a wildcard owner through loopback on the same port", async () => {
    const owner = startOwner(() => handoffBody())
    const file = registrationFile()
    const info: Info = { id: "svc-1", version: "2.4.5", url: `http://0.0.0.0:${owner.port}`, pid: 4242 }
    try {
      await PtyHandoff.prepare(file, info, 2_000)
      expect(owner.hits.map((hit) => hit.path)).toEqual([HANDOFF_PATH])
      expect(sidecar(file).source.url).toBe(`http://0.0.0.0:${owner.port}`)
      expect(sidecar(file).handoff?.ticket).toBe("ticket-abc")
      const env = await PtyHandoff.environment(file)
      expect(JSON.parse(env.OPENCODE_PTY_HANDOFF ?? "null")).toMatchObject({
        instanceID: "instance-1",
        ticket: "ticket-abc",
      })
    } finally {
      owner.stop()
    }
  })

  test("an owner with no terminals publishes an empty handoff that the replacement does not adopt", async () => {
    const owner = startOwner(() => ({ handoff: null }))
    const file = registrationFile()
    const info: Info = { id: "svc-2", version: "2.4.5", url: `http://127.0.0.1:${owner.port}`, pid: 4243 }
    try {
      await PtyHandoff.prepare(file, info, 2_000)
      expect(owner.hits.map((hit) => hit.path)).toEqual([HANDOFF_PATH])
      expect(sidecar(file).handoff).toBeNull()
      expect(sidecar(file).expiresAt).toBeGreaterThan(Date.now())
      expect((await PtyHandoff.environment(file)).OPENCODE_PTY_HANDOFF).toBeUndefined()
    } finally {
      owner.stop()
    }
  })

  test("an expired handoff is refused: the owner is shut down and no ticket is adopted", async () => {
    const owner = startOwner(() => handoffBody(Date.now() - 1_000))
    const file = registrationFile()
    const info: Info = { id: "svc-3", version: "2.4.5", url: `http://127.0.0.1:${owner.port}`, pid: 4244 }
    const warn = console.warn
    console.warn = () => {}
    try {
      await PtyHandoff.prepare(file, info, 2_000)
      expect(owner.hits.map((hit) => hit.path)).toEqual([HANDOFF_PATH, SHUTDOWN_PATH])
      expect(sidecar(file).handoff).toBeNull()
      expect((await PtyHandoff.environment(file)).OPENCODE_PTY_HANDOFF).toBeUndefined()
    } finally {
      console.warn = warn
      owner.stop()
    }
  })

  test("an unexpired ticket already published for the same owner is kept without asking the owner again", async () => {
    const owner = startOwner(() => handoffBody())
    const file = registrationFile()
    const info: Info = { id: "svc-4", version: "2.4.5", url: `http://127.0.0.1:${owner.port}`, pid: 4245 }
    try {
      await PtyHandoff.prepare(file, info, 2_000)
      await PtyHandoff.prepare(file, info, 2_000)
      expect(owner.hits.filter((hit) => hit.path === HANDOFF_PATH)).toHaveLength(1)
    } finally {
      owner.stop()
    }
  })

  test("the handoff request carries the owner's Basic credentials", async () => {
    const owner = startOwner(() => handoffBody())
    const file = registrationFile()
    const info: Info = {
      id: "svc-5",
      version: "2.4.5",
      url: `http://127.0.0.1:${owner.port}`,
      pid: 4246,
      password: "s3cret",
    }
    try {
      await PtyHandoff.prepare(file, info, 2_000)
      const authorization = owner.hits[0]?.authorization ?? ""
      expect(authorization).toMatch(/^Basic /)
      expect(Buffer.from(authorization.slice("Basic ".length), "base64").toString("utf8")).toBe("opencode:s3cret")
    } finally {
      owner.stop()
    }
  })
})
