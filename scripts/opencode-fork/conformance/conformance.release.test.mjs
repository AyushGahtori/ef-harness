// covers: AREA-FORK — conformance helpers: normalize, patched-to-stock token mapping, route and subcommand diffs (unit, no binary)
// Release tier: part of the conformance gate. The real binary run is gate:release, this file is the helper unit tests.
import { describe, expect, it } from "vitest"
import { removeSeededDocument } from "./cases.mjs"
import { diffPointers, routesOf, subcommandsOf } from "./helpers.mjs"
import { mapPatchedToStock, normalize } from "./normalize.mjs"

// ---------------------------------------------------------------- normalize

const ISO = [["C:\\efc\\iso-1", "<ISO>"]]

it("normalize replaces a root in backslash, forward-slash, JSON-escaped and lowercase-drive spellings", () => {
  expect(normalize("C:\\efc\\iso-1\\data\\opencode", { roots: ISO })).toBe("<ISO>\\data\\opencode")
  expect(normalize("C:/efc/iso-1/data", { roots: ISO })).toBe("<ISO>/data")
  expect(normalize('"C:\\\\efc\\\\iso-1\\\\data"', { roots: ISO })).toBe('"<ISO>\\\\data"')
  expect(normalize("c:/efc/iso-1/data", { roots: ISO })).toBe("<ISO>/data")
})

it("normalize replaces the longest root first, so a project under the isolation root gets its own placeholder", () => {
  const roots = [
    ["C:\\x\\iso-1", "<ISO>"],
    ["C:\\x\\iso-1\\project", "<PROJECT>"],
  ]
  expect(normalize("C:\\x\\iso-1\\project\\a.json", { roots })).toBe("<PROJECT>\\a.json")
  expect(normalize("C:\\x\\iso-1\\data", { roots })).toBe("<ISO>\\data")
})

it("normalize masks UUIDs, prefixed IDs, timestamps, durations, PIDs, IPs, ports and versions", () => {
  const cases = [
    ["id 123e4567-e89b-12d3-a456-426614174000 done", "id <UUID> done"],
    ["session ses_abc123XYZ opened", "session <ID> opened"],
    ["at 2026-12-08T10:24:00.123Z", "at <TS>"],
    ["epoch 1765190400000", "epoch <TS>"],
    ["took 42ms", "took <DUR>"],
    ["took 1.5s", "took <DUR>"],
    ["pid 4312 exited", "pid <PID> exited"],
    ["bound 192.168.1.20", "bound <IP>"],
    ["http://localhost:4096/x", "http://localhost:<PORT>/x"],
    ["opencode v2.4.5", "opencode <VERSION>"],
    ["build 0.0.0-latest-2026", "build <VERSION>"],
  ]
  for (const [input, expected] of cases) expect(normalize(input, { roots: [] }), input).toBe(expected)
})

it("normalize leaves unrelated numbers and words alone", () => {
  expect(normalize("12 items in 3 projects", { roots: [] })).toBe("12 items in 3 projects")
})

it("normalize strips ANSI colour codes, CRLF line endings and trailing spaces", () => {
  expect(normalize("\x1b[31mred\x1b[0m\r\nline   \n", { roots: [] })).toBe("red\nline\n")
})

// ---------------------------------------------------------------- token mapping

it("mapPatchedToStock maps string tokens and every occurrence of a global RegExp token", () => {
  expect(mapPatchedToStock("ef-harness/data", [["ef-harness", "opencode"]])).toBe("opencode/data")
  expect(mapPatchedToStock("ef v2.4.5 and ef-cli, ef again", [
      [/\bef-cli\b/g, "opencode"],
      [/\bef\b/g, "opencode"],
    ])).toBe("opencode v2.4.5 and opencode, opencode again")
})

it("mapPatchedToStock applies tokens in order, so the longer ef-cli token must come before ef", () => {
  expect(mapPatchedToStock("ef-cli", [[/\bef\b/g, "opencode"]])).toBe("opencode-cli")
  expect(mapPatchedToStock("ef-cli", [
      [/\bef-cli\b/g, "opencode"],
      [/\bef\b/g, "opencode"],
    ])).toBe("opencode")
})

it("mapPatchedToStock returns the text unchanged when no token matches", () => {
  expect(mapPatchedToStock("nothing here", [["EF Harness", "OpenCode"]])).toBe("nothing here")
})

// ---------------------------------------------------------------- --help subcommand parser

const ROOT_HELP = `DESCRIPTION
  EF Harness command line interface

USAGE
  ef <subcommand> [flags] [<directory>]

SUBCOMMANDS
  upgrade, update    Upgrade EF Harness to the latest or a specific version
  uninstall          Uninstall EF Harness
  service            Manage the background server

GLOBAL FLAGS
  --help, -h         Show help information
`

it("subcommandsOf reads names and aliases from the SUBCOMMANDS section only", () => {
  expect(subcommandsOf(ROOT_HELP)).toStrictEqual(["upgrade", "update", "uninstall", "service"])
})

it("subcommandsOf stops at the first blank line of the section", () => {
  expect(subcommandsOf("SUBCOMMANDS\n  alpha   first\n\n  beta    second\n")).toStrictEqual(["alpha"])
})

it("subcommandsOf returns nothing for a leaf command with no SUBCOMMANDS section", () => {
  expect(subcommandsOf("DESCRIPTION\n  Start the v2 API\n\nFLAGS\n  --port integer\n")).toStrictEqual([])
})

it("subcommandsOf ignores wrapped and indented description lines", () => {
  expect(subcommandsOf("SUBCOMMANDS\n  debug    Debugging and\n      troubleshooting tools\n")).toStrictEqual(["debug"])
})

// ---------------------------------------------------------------- OpenAPI diff

it("diffPointers reports nothing for equal documents", () => {
  expect(diffPointers({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 2] } })).toStrictEqual([])
})

it("diffPointers reports the pointer of a changed leaf", () => {
  expect(diffPointers({ a: 1, b: { c: 2 } }, { a: 1, b: { c: 3 } })).toStrictEqual(["/b/c"])
})

it("diffPointers marks a key present on one side only, so an allowlist prefix still matches it", () => {
  expect(diffPointers({}, { x: 1 })).toStrictEqual(["/x (patched only)"])
  expect(diffPointers({ x: 1 }, {})).toStrictEqual(["/x (stock only)"])
})

it("diffPointers compares arrays by index and reports the extra element", () => {
  expect(diffPointers([1, 2], [1, 2, 3])).toStrictEqual(["/2 (patched only)"])
})

it("diffPointers reports a type mismatch at the mismatched value", () => {
  expect(diffPointers({ a: "x" }, { a: {} })).toStrictEqual(["/a"])
  expect(diffPointers([], {})).toStrictEqual(["/"])
})

it("diffPointers escapes ~ and / in keys as RFC 6901 requires", () => {
  expect(diffPointers({ "a/b": 1 }, { "a/b": 2 })).toStrictEqual(["/a~1b"])
  expect(diffPointers({ "m~n": 1 }, { "m~n": 2 })).toStrictEqual(["/m~0n"])
})

it("diffPointers reports a top-level primitive change at the root pointer", () => {
  expect(diffPointers(1, 2)).toStrictEqual(["/"])
})

it("routesOf lists sorted METHOD path operationId lines, ignoring non-operation keys", () => {
  const doc = {
    paths: {
      "/api/session": { get: { operationId: "session.list" }, parameters: [{ name: "x" }], post: {} },
      "/global/health": { get: {} },
    },
  }
  expect(routesOf(doc)).toStrictEqual(["GET /api/session session.list", "GET /global/health -", "POST /api/session -"])
})

it("routesOf returns nothing for a document without paths", () => {
  expect(routesOf({})).toStrictEqual([])
})

// ---------------------------------------------------------------- F10 and F5 structural transform

it("removeSeededDocument removes exactly the seeded document entry", () => {
  const before = `[
  {
    "type": "document",
    "path": "<ISO>\\\\config\\\\ef-harness\\\\opencode.json",
    "info": {
      "$schema": "https://opencode.ai/config.json"
    }
  },
  {
    "type": "directory",
    "path": "<ISO>\\\\config\\\\ef-harness"
  }
]`
  const after = `[
  {
    "type": "directory",
    "path": "<ISO>\\\\config\\\\ef-harness"
  }
]`
  expect(removeSeededDocument(before)).toBe(after)
})

it("removeSeededDocument leaves output without a document entry unchanged", () => {
  const text = `[\n  {\n    "type": "directory",\n    "path": "<ISO>\\\\config\\\\opencode"\n  }\n]`
  expect(removeSeededDocument(text)).toBe(text)
})
