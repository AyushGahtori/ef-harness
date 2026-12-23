import type { PluginOptions } from "@opencode/plugin/gui"
import type { BridgePluginGui, BridgePluginGuis, Entry } from "@opencode/plugin/gui/host"

/** How long main may take to answer the first request before the window settles with no plugin GUIs. */
export const PLUGIN_GUI_INITIAL_TIMEOUT_MS = 10_000

/**
 * A bundle whose evaluation fails is tried again this many times, a second longer each time, before the window gives
 * up. The bundle loads the app's shared modules lazily, and one of those fetches can fail while the dev server is
 * still compiling it; without a retry that one miss leaves the window with no plugin GUI until main pushes again.
 */
export const PLUGIN_GUI_EVALUATE_RETRIES = 3
export const PLUGIN_GUI_RETRY_DELAY_MS = 1_000

/** A plugin's `./gui-experimental` bundle as this window evaluated it, at one revision. */
export type LoadedPluginGui = {
  readonly id: string
  readonly revision: string
  readonly definition: Entry
  readonly options: PluginOptions
}

type Cache = ReadonlyMap<string, LoadedPluginGui>

const EMPTY: Cache = new Map()

/**
 * The plugin GUIs this window runs. `attempt` names the request or evaluation whose result counts; a push starts a new
 * one, so a slower result of an older list never lands.
 */
export type PluginGuiState =
  /** Waiting for main's first list, by reply or push. */
  | { readonly status: "awaiting"; readonly attempt: number }
  /** Evaluating the bundles of `target` that `cache` does not hold at their revision. */
  | {
      readonly status: "evaluating"
      readonly attempt: number
      /** An earlier list or failure already published, so the window has settled. */
      readonly settled: boolean
      readonly target: BridgePluginGuis
      readonly cache: Cache
      /** How many times this list's evaluation has been tried again after failing. */
      readonly retries: number
    }
  /** Published; `cache` holds each running plugin at its revision, so an unchanged one keeps its definition. */
  | { readonly status: "loaded"; readonly attempt: number; readonly cache: Cache }
  /** The first list never came or did not evaluate: published empty so themes settle, until main pushes again. */
  | { readonly status: "failed"; readonly attempt: number }
  | { readonly status: "disposed" }

export type PluginGuiEvent =
  | { readonly type: "initial.resolved"; readonly attempt: number; readonly guis: BridgePluginGuis }
  | { readonly type: "initial.failed"; readonly attempt: number; readonly cause: unknown }
  | { readonly type: "timeout"; readonly attempt: number }
  | { readonly type: "pushed"; readonly guis: BridgePluginGuis }
  | { readonly type: "evaluated"; readonly attempt: number; readonly loaded: readonly LoadedPluginGui[] }
  | { readonly type: "evaluate.failed"; readonly attempt: number; readonly cause: unknown }
  | { readonly type: "disposed" }

export type PluginGuiEffect =
  | { readonly type: "fetch.initial"; readonly attempt: number }
  | { readonly type: "timer.start"; readonly attempt: number }
  | { readonly type: "timer.stop" }
  | {
      readonly type: "evaluate"
      readonly attempt: number
      readonly plugins: readonly BridgePluginGui[]
      /** Present on a retry: how long the driver waits before evaluating again. */
      readonly delayMs?: number
    }
  | { readonly type: "publish"; readonly plugins: readonly LoadedPluginGui[]; readonly reserved: readonly string[] }
  | { readonly type: "log"; readonly cause: unknown }

export type PluginGuiTransition = {
  readonly state: PluginGuiState
  readonly effects: readonly PluginGuiEffect[]
}

const TIMER_STOP: PluginGuiEffect = { type: "timer.stop" }

/** Asks main for its list, bounded by a timeout. */
export function createPluginGuiState(): PluginGuiTransition {
  return {
    state: { status: "awaiting", attempt: 1 },
    effects: [
      { type: "fetch.initial", attempt: 1 },
      { type: "timer.start", attempt: 1 },
    ],
  }
}

export function transitionPluginGui(state: PluginGuiState, event: PluginGuiEvent): PluginGuiTransition {
  if (state.status === "disposed") return { state, effects: [] }

  if (event.type === "disposed")
    return { state: { status: "disposed" }, effects: state.status === "awaiting" ? [TIMER_STOP] : [] }

  if (state.status === "awaiting") {
    if (event.type === "pushed") return receive(state.attempt + 1, false, EMPTY, event.guis, true)

    if (event.type !== "initial.resolved" && event.type !== "initial.failed" && event.type !== "timeout")
      return { state, effects: [] }

    if (event.attempt !== state.attempt) return { state, effects: [] }

    if (event.type === "initial.resolved") return receive(state.attempt + 1, false, EMPTY, event.guis, true)

    return {
      state: { status: "failed", attempt: state.attempt },
      effects: [
        TIMER_STOP,
        { type: "publish", plugins: [], reserved: [] },
        { type: "log", cause: event.type === "timeout" ? new Error("Main did not list plugin GUIs") : event.cause },
      ],
    }
  }

  if (event.type === "pushed") {
    if (state.status === "evaluating") return receive(state.attempt + 1, state.settled, state.cache, event.guis, false)

    return receive(state.attempt + 1, true, state.status === "loaded" ? state.cache : EMPTY, event.guis, false)
  }

  // A first reply slower than the timeout still loads, unless main pushed a newer list since.
  if (state.status === "failed" && event.type === "initial.resolved" && event.attempt === state.attempt)
    return receive(state.attempt + 1, true, EMPTY, event.guis, false)

  if (state.status !== "evaluating") return { state, effects: [] }

  if (event.type === "evaluated" && event.attempt === state.attempt) {
    const fresh = toCache(event.loaded)

    const plugins = state.target.plugins.flatMap((plugin) => {
      const loaded = fresh.get(plugin.id) ?? state.cache.get(plugin.id)

      return loaded ? [loaded] : []
    })

    return {
      state: { status: "loaded", attempt: state.attempt, cache: toCache(plugins) },
      effects: [{ type: "publish", plugins, reserved: state.target.reserved }],
    }
  }

  if (event.type !== "evaluate.failed" || event.attempt !== state.attempt) return { state, effects: [] }

  // A new attempt, so the failed one's late result is ignored; the list and cache stay as they were.
  if (state.retries < PLUGIN_GUI_EVALUATE_RETRIES) {
    const attempt = state.attempt + 1

    return {
      state: { ...state, attempt, retries: state.retries + 1 },
      effects: [
        {
          type: "evaluate",
          attempt,
          plugins: missingOf(state.target, state.cache),
          delayMs: PLUGIN_GUI_RETRY_DELAY_MS * (state.retries + 1),
        },
      ],
    }
  }

  // After a reload fails, the plugins that already run keep running.
  if (state.settled)
    return {
      state: { status: "loaded", attempt: state.attempt, cache: state.cache },
      effects: [{ type: "log", cause: event.cause }],
    }

  return {
    state: { status: "failed", attempt: state.attempt },
    effects: [
      { type: "publish", plugins: [], reserved: state.target.reserved },
      { type: "log", cause: event.cause },
    ],
  }
}

/** Publishes a list whose every revision is cached, or evaluates the bundles that are new to this window. */
function receive(
  attempt: number,
  settled: boolean,
  cache: Cache,
  guis: BridgePluginGuis,
  stopTimer: boolean,
): PluginGuiTransition {
  const stop = stopTimer ? [TIMER_STOP] : []
  const missing = missingOf(guis, cache)

  if (missing.length > 0)
    return {
      state: { status: "evaluating", attempt, settled, target: guis, cache, retries: 0 },
      effects: [...stop, { type: "evaluate", attempt, plugins: missing }],
    }

  const plugins = guis.plugins.flatMap((plugin) => {
    const loaded = cache.get(plugin.id)

    return loaded ? [loaded] : []
  })

  return {
    state: { status: "loaded", attempt, cache: toCache(plugins) },
    effects: [...stop, { type: "publish", plugins, reserved: guis.reserved }],
  }
}

/** The bundles of `guis` that `cache` does not hold at their revision. */
function missingOf(guis: BridgePluginGuis, cache: Cache) {
  return guis.plugins.filter((plugin) => cache.get(plugin.id)?.revision !== plugin.revision)
}

function toCache(plugins: readonly LoadedPluginGui[]): Cache {
  return new Map(plugins.map((plugin) => [plugin.id, plugin]))
}
