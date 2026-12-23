import { describe, expect, test } from "bun:test"
import type { BridgePluginGui, BridgePluginGuis } from "@opencode/plugin/gui/host"
import {
  createPluginGuiState,
  PLUGIN_GUI_EVALUATE_RETRIES,
  PLUGIN_GUI_RETRY_DELAY_MS,
  transitionPluginGui,
  type LoadedPluginGui,
  type PluginGuiEffect,
  type PluginGuiEvent,
  type PluginGuiState,
} from "./plugin-gui-machine"

/** Fails the evaluation of `attempt` and every retry after it, so the window gives up. */
const failing = (first: number): PluginGuiEvent[] =>
  Array.from({ length: PLUGIN_GUI_EVALUATE_RETRIES + 1 }, (_, index) => ({
    type: "evaluate.failed" as const,
    attempt: first + index,
    cause: new Error("chunk"),
  }))

const gui = (id: string, revision: string): BridgePluginGui => ({ id, revision, code: "", options: {} })

const guis = (plugins: BridgePluginGui[], reserved: string[] = []): BridgePluginGuis => ({ plugins, reserved })

const evaluated = (plugin: BridgePluginGui): LoadedPluginGui => ({
  id: plugin.id,
  revision: plugin.revision,
  options: plugin.options,
  definition: { id: plugin.id },
})

function run(events: PluginGuiEvent[], state: PluginGuiState = createPluginGuiState().state) {
  return events.reduce<{ state: PluginGuiState; effects: PluginGuiEffect[] }>(
    (current, event) => {
      const next = transitionPluginGui(current.state, event)

      return { state: next.state, effects: [...current.effects, ...next.effects] }
    },
    { state, effects: [] },
  )
}

function published(effects: readonly PluginGuiEffect[]) {
  return effects.flatMap((effect) =>
    effect.type === "publish" ? [effect.plugins.map((plugin) => `${plugin.id}@${plugin.revision}`)] : [],
  )
}

describe("plugin GUI machine", () => {
  test("starts the first request with its timeout", () => {
    expect(createPluginGuiState()).toEqual({
      state: { status: "awaiting", attempt: 1 },
      effects: [
        { type: "fetch.initial", attempt: 1 },
        { type: "timer.start", attempt: 1 },
      ],
    })
  })

  test("a rejected first request settles with no plugins, and a later push recovers", () => {
    const failed = run([{ type: "initial.failed", attempt: 1, cause: new Error("ipc") }])

    expect(failed.state.status).toBe("failed")
    expect(failed.effects).toContainEqual({ type: "timer.stop" })
    expect(published(failed.effects)).toEqual([[]])

    const acme = gui("acme", "r1")
    const pushed = transitionPluginGui(failed.state, { type: "pushed", guis: guis([acme]) })

    expect(pushed.state).toMatchObject({ status: "evaluating", settled: true })

    const loaded = transitionPluginGui(pushed.state, {
      type: "evaluated",
      attempt: pushed.state.status === "evaluating" ? pushed.state.attempt : 0,
      loaded: [evaluated(acme)],
    })

    expect(published(loaded.effects)).toEqual([["acme@r1"]])
  })

  test("a first request main never answers times out and settles", () => {
    const timedOut = run([{ type: "timeout", attempt: 1 }])

    expect(timedOut.state.status).toBe("failed")
    expect(published(timedOut.effects)).toEqual([[]])

    // The reply that finally arrives still loads.
    const late = transitionPluginGui(timedOut.state, {
      type: "initial.resolved",
      attempt: 1,
      guis: guis([gui("acme", "r1")]),
    })

    expect(late.state.status).toBe("evaluating")
  })

  test("a push before the first reply wins, and the late reply is ignored", () => {
    const pushed = run([{ type: "pushed", guis: guis([], ["file"]) }])

    expect(pushed.effects).toEqual([{ type: "timer.stop" }, { type: "publish", plugins: [], reserved: ["file"] }])

    const late = transitionPluginGui(pushed.state, {
      type: "initial.resolved",
      attempt: 1,
      guis: guis([gui("acme", "r1")]),
    })

    expect(late.state).toBe(pushed.state)
    expect(late.effects).toEqual([])
  })

  test("a slow evaluation of an older push never lands over a newer one", () => {
    const r1 = gui("acme", "r1")
    const r2 = gui("acme", "r2")
    const first = run([{ type: "initial.resolved", attempt: 1, guis: guis([r1]) }])
    const second = transitionPluginGui(first.state, { type: "pushed", guis: guis([r2]) })
    const fast = transitionPluginGui(second.state, { type: "evaluated", attempt: 3, loaded: [evaluated(r2)] })

    expect(published(fast.effects)).toEqual([["acme@r2"]])

    const slow = transitionPluginGui(fast.state, { type: "evaluated", attempt: 2, loaded: [evaluated(r1)] })

    expect(slow.state).toBe(fast.state)
    expect(slow.effects).toEqual([])
    expect(fast.state.status === "loaded" && fast.state.cache.get("acme")?.revision).toBe("r2")
  })

  test("a removed plugin is not brought back by a slower evaluation", () => {
    const r1 = gui("acme", "r1")
    const first = run([{ type: "initial.resolved", attempt: 1, guis: guis([r1]) }])
    const removed = transitionPluginGui(first.state, { type: "pushed", guis: guis([]) })

    expect(published(removed.effects)).toEqual([[]])

    const slow = transitionPluginGui(removed.state, { type: "evaluated", attempt: 2, loaded: [evaluated(r1)] })

    expect(slow.state).toBe(removed.state)
    expect(removed.state.status === "loaded" && removed.state.cache.size).toBe(0)
  })

  test("an unchanged revision publishes the cached definition without evaluating", () => {
    const acme = gui("acme", "r1")
    const definition = evaluated(acme)

    const loaded = run([
      { type: "initial.resolved", attempt: 1, guis: guis([acme]) },
      { type: "evaluated", attempt: 2, loaded: [definition] },
    ])

    const again = transitionPluginGui(loaded.state, { type: "pushed", guis: guis([acme], ["x"]) })

    expect(again.effects).toEqual([{ type: "publish", plugins: [definition], reserved: ["x"] }])
  })

  test("a first evaluation that fails settles empty, keeping the reserved ids", () => {
    const failed = run([
      { type: "initial.resolved", attempt: 1, guis: guis([gui("acme", "r1")], ["file"]) },
      ...failing(2),
    ])

    expect(failed.state.status).toBe("failed")
    expect(failed.effects).toContainEqual({ type: "publish", plugins: [], reserved: ["file"] })
  })

  test("a reload that fails keeps the plugins that already run", () => {
    const r1 = gui("acme", "r1")

    const loaded = run([
      { type: "initial.resolved", attempt: 1, guis: guis([r1]) },
      { type: "evaluated", attempt: 2, loaded: [evaluated(r1)] },
    ])

    const reload = run(
      [
        { type: "pushed", guis: guis([gui("acme", "r2")]) },
        ...failing(3),
      ],
      loaded.state,
    )

    expect(reload.state.status === "loaded" && reload.state.cache.get("acme")?.revision).toBe("r1")
    expect(published(reload.effects)).toEqual([])
  })

  test("a failed evaluation is tried again, a second longer each time, and a retry that works publishes", () => {
    const acme = gui("acme", "r1")

    const first = run([
      { type: "initial.resolved", attempt: 1, guis: guis([acme]) },
      { type: "evaluate.failed", attempt: 2, cause: new Error("chunk") },
    ])

    expect(first.state.status).toBe("evaluating")
    expect(first.effects).toContainEqual({
      type: "evaluate",
      attempt: 3,
      plugins: [acme],
      delayMs: PLUGIN_GUI_RETRY_DELAY_MS,
    })
    expect(published(first.effects)).toEqual([])

    const second = run([{ type: "evaluate.failed", attempt: 3, cause: new Error("chunk") }], first.state)

    expect(second.effects).toEqual([
      { type: "evaluate", attempt: 4, plugins: [acme], delayMs: PLUGIN_GUI_RETRY_DELAY_MS * 2 },
    ])

    const recovered = run([{ type: "evaluated", attempt: 4, loaded: [evaluated(acme)] }], second.state)

    expect(recovered.state.status).toBe("loaded")
    expect(published(recovered.effects)).toEqual([["acme@r1"]])
  })

  test("the failure of an attempt a retry replaced is ignored", () => {
    const first = run([
      { type: "initial.resolved", attempt: 1, guis: guis([gui("acme", "r1")]) },
      { type: "evaluate.failed", attempt: 2, cause: new Error("chunk") },
    ])

    const stale = run([{ type: "evaluate.failed", attempt: 2, cause: new Error("late") }], first.state)

    expect(stale.state).toBe(first.state)
    expect(stale.effects).toEqual([])
  })

  test("a push after a failed try starts over with a fresh retry count", () => {
    const failedOnce = run([
      { type: "initial.resolved", attempt: 1, guis: guis([gui("acme", "r1")]) },
      { type: "evaluate.failed", attempt: 2, cause: new Error("chunk") },
    ])

    const pushed = run([{ type: "pushed", guis: guis([gui("acme", "r2")]) }], failedOnce.state)

    expect(pushed.state.status === "evaluating" && pushed.state.retries).toBe(0)
    expect(pushed.effects).toEqual([{ type: "evaluate", attempt: 4, plugins: [gui("acme", "r2")] }])
  })

  test("disposal stops the timer and ignores late results", () => {
    const disposed = transitionPluginGui(createPluginGuiState().state, { type: "disposed" })

    expect(disposed).toEqual({ state: { status: "disposed" }, effects: [{ type: "timer.stop" }] })

    const late = transitionPluginGui(disposed.state, { type: "initial.resolved", attempt: 1, guis: guis([]) })

    expect(late.state).toBe(disposed.state)
    expect(late.effects).toEqual([])
  })
})
