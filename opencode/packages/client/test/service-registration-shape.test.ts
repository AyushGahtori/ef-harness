// covers: F23 — a registration that lacks a string url or a valid pid is not a service yet; discover never throws on it
import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { discover } from "../src/promise/service"
import { connectableURL, probeResult, registrationInfo } from "../src/service-probe"

const valid = { id: "a", version: "v", url: "http://127.0.0.1:1", pid: 5, password: "p" }

test("only a registration with a string url and a positive pid is accepted", () => {
  expect(registrationInfo(valid)).toEqual(valid)
  expect(registrationInfo({ password: "secret" })).toBeUndefined()
  expect(registrationInfo({ url: "http://127.0.0.1:1", pid: 0 })).toBeUndefined()
  expect(registrationInfo({ url: 1, pid: 1 })).toBeUndefined()
  expect(registrationInfo({ url: "http://127.0.0.1:1", pid: 5, id: 3 })).toBeUndefined()
  expect(registrationInfo(null)).toBeUndefined()
  expect(registrationInfo("text")).toBeUndefined()
})

test("connectableURL and probeResult treat a missing url as no service instead of throwing", async () => {
  expect(connectableURL(undefined as never)).toBe("")
  await expect(probeResult({ pid: 5 } as never)).resolves.toEqual({ service: undefined, timedOut: false })
})

test("a registration file without a url is not registered, and discover does not throw", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ef-shape-"))
  const file = path.join(dir, "service-local.json")
  try {
    writeFileSync(file, JSON.stringify({ password: "secret" }))
    await expect(discover({ file })).resolves.toBeUndefined()
    writeFileSync(file, "{not json")
    await expect(discover({ file })).resolves.toBeUndefined()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
