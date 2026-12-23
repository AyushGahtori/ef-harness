import { expect, test } from "bun:test"
import { createKeepAwake } from "./harnessd-status"

test("the PC is kept awake only while a build or planning runs", async () => {
  let rows: unknown[] | Error = []
  const calls: string[] = []
  const keep = createKeepAwake(
    async () => {
      if (rows instanceof Error) throw rows
      return { projects: rows }
    },
    { start: () => (calls.push("start"), 7), stop: (id) => calls.push(`stop ${id}`) },
  )
  const after = async (next: unknown[] | Error) => {
    rows = next
    await keep.tick()
    return calls.join(",")
  }
  expect(await after([])).toBe("")
  expect(await after([{ planning: true }])).toBe("start")
  expect(await after([{ building: true }])).toBe("start")
  expect(await after([{ building: false }])).toBe("start,stop 7")
  expect(await after([{ workers: 1 }])).toBe("start,stop 7,start")
  expect(await after(new Error("backend gone"))).toBe("start,stop 7,start,stop 7")
  await after([{ building: true }])
  keep.stop()
  expect(calls.at(-1)).toBe("stop 7")
})
