import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  answersInfo,
  applyEnv,
  loopbackURL,
  lockedServiceEnv,
  pickCloneDir,
  readRegisteredService,
  registeredServiceLive,
  type RegisteredService,
} from "./dev-profile"

const dirs: string[] = []
const expectedAuth = "Basic " + Buffer.from("opencode:s3cret").toString("base64")

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "ef-dev-profile-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("registered service", () => {
  test("reads the pid, url and password, and treats a missing or broken file as absent", () => {
    const dir = scratch()
    const file = join(dir, "service-local.json")
    expect(readRegisteredService(file)).toBeUndefined()
    writeFileSync(file, "{not json")
    expect(readRegisteredService(file)).toBeUndefined()
    writeFileSync(file, JSON.stringify({ pid: 4242, url: "http://0.0.0.0:3300" }))
    expect(readRegisteredService(file)).toEqual({ pid: 4242, url: "http://0.0.0.0:3300" })
    writeFileSync(file, JSON.stringify({ pid: 4242, url: "http://0.0.0.0:3300", password: "s3cret" }))
    expect(readRegisteredService(file)).toEqual({ pid: 4242, url: "http://0.0.0.0:3300", password: "s3cret" })
  })

  test("refuses a pid that cannot name one process", () => {
    const file = join(scratch(), "service-local.json")
    for (const pid of [0, -1, 1.5]) {
      writeFileSync(file, JSON.stringify({ pid, url: "http://127.0.0.1:3300" }))
      expect(readRegisteredService(file)).toBeUndefined()
    }
  })

  test("maps wildcard binds to loopback for the probe", () => {
    expect(loopbackURL("http://0.0.0.0:3300")).toBe("http://127.0.0.1:3300")
    expect(loopbackURL("http://[::]:3300")).toBe("http://[::1]:3300")
    expect(loopbackURL("http://127.0.0.1:3300")).toBe("http://127.0.0.1:3300")
  })

  test("is live only when the pid runs and the server answers for that pid (a live pid alone is not enough)", async () => {
    const file = join(scratch(), "service-local.json")
    writeFileSync(file, JSON.stringify({ pid: 4242, url: "http://127.0.0.1:3300" }))
    const asked: RegisteredService[] = []
    const answering = async (service: RegisteredService) => {
      asked.push(service)
      return true
    }

    expect(await registeredServiceLive(file, { isPidAlive: () => false, answers: answering })).toBe(false)
    expect(asked).toEqual([])
    expect(await registeredServiceLive(file, { isPidAlive: () => true, answers: async () => false })).toBe(false)
    expect(await registeredServiceLive(file, { isPidAlive: () => true, answers: answering })).toBe(true)
    expect(asked).toEqual([{ pid: 4242, url: "http://127.0.0.1:3300" }])
    expect(
      await registeredServiceLive(join(scratch(), "absent.json"), { isPidAlive: () => true, answers: answering }),
    ).toBe(false)
  })

  test("answersInfo needs the registered pid and credentials; a closed port is not answering", async () => {
    const owner = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        if (new URL(request.url).pathname !== "/api/info") return new Response("", { status: 404 })
        if (request.headers.get("authorization") !== expectedAuth) return new Response("", { status: 401 })
        return Response.json({ pid: 4242 })
      },
    })
    const url = `http://127.0.0.1:${owner.port}`
    try {
      expect(await answersInfo({ pid: 4242, url, password: "s3cret" })).toBe(true)
      expect(await answersInfo({ pid: 4242, url })).toBe(false)
      expect(await answersInfo({ pid: 4242, url, password: "wrong" })).toBe(false)
      expect(await answersInfo({ pid: 9999, url, password: "s3cret" })).toBe(false)
    } finally {
      owner.stop(true)
    }
    expect(await answersInfo({ pid: 4242, url, password: "s3cret" }, 500)).toBe(false)
  })
})

describe("clone directory", () => {
  test("uses the slug directory when it is free, and skips locked ones", () => {
    const root = "/tmp/root"
    expect(pickCloneDir(root, "abc12345", () => false)).toBe(join(root, "opencode-desktop-dev-abc12345"))
    const locked = new Set([join(root, "opencode-desktop-dev-abc12345"), join(root, "opencode-desktop-dev-abc12345-1")])
    expect(pickCloneDir(root, "abc12345", (dir) => locked.has(dir))).toBe(join(root, "opencode-desktop-dev-abc12345-2"))
  })

  test("fails clearly when every candidate is locked", () => {
    expect(() => pickCloneDir("/tmp/root", "abc12345", () => true)).toThrow("no unlocked dev clone directory")
  })
})

describe("locked-profile service environment", () => {
  const base = { serviceFile: "/state/service-local.json", sourceDir: "/state" }

  test("reuses the live service with its registration file", () => {
    expect(lockedServiceEnv({ ...base, callerReuse: false, live: true })).toEqual({
      XDG_STATE_HOME: "/state",
      OPENCODE_DESKTOP_REUSE_SERVICE_FILE: "/state/service-local.json",
      OPENCODE_DESKTOP_REUSE_SERVER: "1",
      OPENCODE_DESKTOP_ISOLATED_SERVER: "0",
    })
  })

  test("starts an isolated service and drops a stale reuse file when nothing is live", () => {
    expect(lockedServiceEnv({ ...base, callerReuse: false, live: false })).toEqual({
      OPENCODE_DESKTOP_REUSE_SERVICE_FILE: undefined,
      OPENCODE_DESKTOP_REUSE_SERVER: "0",
      OPENCODE_DESKTOP_ISOLATED_SERVER: "1",
    })
  })

  test("never overwrites a caller's explicit reuse", () => {
    expect(lockedServiceEnv({ ...base, callerReuse: true, live: false })).toEqual({})
    expect(lockedServiceEnv({ ...base, callerReuse: true, live: true })).toEqual({})
  })

  test("applyEnv sets values and deletes keys set to undefined", () => {
    process.env.EF_TEST_KEEP = "old"
    process.env.EF_TEST_DROP = "gone"
    applyEnv({ EF_TEST_KEEP: "new", EF_TEST_DROP: undefined, EF_TEST_ADD: "added" })
    expect(process.env.EF_TEST_KEEP).toBe("new")
    expect(process.env.EF_TEST_DROP).toBeUndefined()
    expect(process.env.EF_TEST_ADD).toBe("added")
    delete process.env.EF_TEST_KEEP
    delete process.env.EF_TEST_ADD
  })
})
