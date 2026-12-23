import { expect, test } from "bun:test"
import { redact, reportUrl } from "./report"

test("a report carries no paths, keys, addresses or e-mail addresses", () => {
  const line =
    "Failed for dev@example.com at C:\\Users\\Someone\\secret app\\a.ts using sk-proj-4f9a8b7c6d5e4f3a2b1c and https://x.test/?t=1 in /home/someone/work"
  const out = redact(line)

  expect(out).not.toMatch(/Someone|someone|sk-proj|example\.com|x\.test/)
})

test("only the first line of the error is sent, to EF's own tracker", () => {
  const url = new URL(reportUrl("TypeError: x is undefined\n  at secretFunction (app.ts:1)", "0.2.0", "windows"))

  expect(url.pathname).toBe("/ayushgahtori/ef-harness/issues/new")
  expect(url.searchParams.get("body")).toContain("TypeError: x is undefined")
  expect(url.searchParams.get("body")).not.toContain("secretFunction")
})
