import { describe, expect, test } from "bun:test"
import type { Item } from "./host"
import { slotContributions } from "./render"

// The DOM mount of PluginSlot is not run here: the bun test preload compiles render.tsx's JSX without its runtime
// import, so the slot's selection is what the tests cover. The sidebar mounts the slot in HomeProjectSlot.
interface Contribution {
  readonly at: "sidebar.project" | "session.panel.new"
  readonly order?: number
  readonly render: () => null
}

function entry(key: string, value: Contribution): Item<Contribution> {
  return { key, plugin: key.split(".")[0] ?? key, value }
}

describe("sidebar.project slot selection", () => {
  test("keeps the sidebar.project contributions in ascending order and drops the other slots", () => {
    const items = [
      entry("acme.late", { at: "sidebar.project", order: 2, render: () => null }),
      entry("other.panel", { at: "session.panel.new", render: () => null }),
      entry("acme.early", { at: "sidebar.project", order: 1, render: () => null }),
    ]

    expect(slotContributions(items, "sidebar.project").map((item) => item.key)).toEqual(["acme.early", "acme.late"])
  })

  test("an empty slot selects nothing", () => {
    expect(slotContributions([], "sidebar.project")).toEqual([])
    const onlyOtherSlots = [entry("other.panel", { at: "session.panel.new", render: () => null })]
    expect(slotContributions(onlyOtherSlots, "sidebar.project")).toEqual([])
  })
})
