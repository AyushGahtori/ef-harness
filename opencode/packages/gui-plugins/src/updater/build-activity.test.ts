import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ACTIVITY_STALE_MS, activeBuildCount, activityFile } from "./build-activity"

// F21: the activity file says whether an EF build is running. A missing, unreadable or stale file means none.

const dir = mkdtempSync(join(tmpdir(), "ef-activity-"))
const file = join(dir, "build-activity.json")
const now = 1_000_000

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe("activeBuildCount", () => {
  test("counts running builds from a fresh file", () => {
    writeFileSync(file, JSON.stringify({ active: true, builds: 2, at: now }))
    expect(activeBuildCount(file, now)).toBe(2)
  })

  test("reports none when the daemon says idle", () => {
    writeFileSync(file, JSON.stringify({ active: false, builds: 0, at: now }))
    expect(activeBuildCount(file, now)).toBe(0)
  })

  test("treats a stale file as none", () => {
    writeFileSync(file, JSON.stringify({ active: true, builds: 1, at: now - ACTIVITY_STALE_MS - 1 }))
    expect(activeBuildCount(file, now)).toBe(0)
  })

  test("treats a missing or unreadable file as none", () => {
    expect(activeBuildCount(join(dir, "missing.json"), now)).toBe(0)
    writeFileSync(file, "{not json")
    expect(activeBuildCount(file, now)).toBe(0)
  })

  test("reads the EF_BUILD_ACTIVITY_FILE override", () => {
    expect(activityFile({ EF_BUILD_ACTIVITY_FILE: "C:/x/build-activity.json" })).toBe("C:/x/build-activity.json")
  })
})
