import { afterEach, expect, mock, test } from "bun:test"
import type { JSX } from "solid-js"
import { render } from "solid-js/web"
import type { Item } from "./host"

// The mount test renders the real PluginSlot. Only the host lookup is replaced: the slot reads its contributions from
// `items` and gives each one a context. The For list, the Contribution boundary and each contribution's JSX run for real.
// Rendering JSX needs the automatic runtime import, which the shared test preload provides (ui/test/solid-jsx.ts).
type Contribution = {
  readonly at: "sidebar.project" | "session.panel.new"
  readonly order?: number
  readonly render: (input: { readonly title: string }) => JSX.Element
}

let entries: Item<Contribution>[] = []
mock.module("./host", () => ({
  usePluginHost: () => ({
    items: () => entries,
    context: (plugin: string) => ({ plugin }),
    fail: () => undefined,
  }),
}))

const { PluginSlot } = await import("./render")

let dispose: (() => void) | undefined
let container: HTMLDivElement | undefined

afterEach(() => {
  dispose?.()
  container?.remove()
  dispose = undefined
  container = undefined
  entries = []
})

function mount() {
  container = document.createElement("div")
  document.body.appendChild(container)
  dispose = render(
    () => (
      <PluginSlot
        at="sidebar.project"
        input={{ directory: "/work/app", projectId: "p1", title: "App" }}
        fallback={<span data-testid="empty">no project plugins</span>}
      />
    ),
    container,
  )
  return container
}

test("sidebar.project slot mount: renders each registered contribution in order, with the project input", () => {
  entries = [
    {
      key: "acme.late",
      plugin: "acme",
      value: { at: "sidebar.project", order: 2, render: (input) => <span data-slot="sidebar">{input.title} late</span> },
    },
    {
      key: "other.panel",
      plugin: "other",
      value: { at: "session.panel.new", render: () => <span data-slot="panel">panel</span> },
    },
    {
      key: "acme.early",
      plugin: "acme",
      value: { at: "sidebar.project", order: 1, render: (input) => <span data-slot="sidebar">{input.title} early</span> },
    },
  ]
  const root = mount()
  expect([...root.querySelectorAll("[data-slot='sidebar']")].map((row) => row.textContent)).toEqual([
    "App early",
    "App late",
  ])
  expect(root.querySelector("[data-slot='panel']")).toBeNull()
  expect(root.querySelector("[data-testid='empty']")).toBeNull()
})

test("sidebar.project slot mount: an empty slot renders its fallback and nothing else", () => {
  entries = [{ key: "other.panel", plugin: "other", value: { at: "session.panel.new", render: () => <span>panel</span> } }]
  const root = mount()
  expect(root.textContent).toBe("no project plugins")
})
