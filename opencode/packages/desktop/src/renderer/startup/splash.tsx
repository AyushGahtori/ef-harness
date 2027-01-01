import { Splash } from "@opencode/ui/logo"
import type { Platform } from "@opencode/app/desktop"
import { For, onCleanup, onMount } from "solid-js"
import { SPLASH_ART } from "./splash-art"
import "./splash.css"

type Art = (typeof SPLASH_ART)[keyof typeof SPLASH_ART]

/** One of the Reef's sprites. `scale` is CSS pixels per art pixel. */
function Sprite(props: { art: Art; scale: number; class: string }) {
  return (
    <svg
      class={props.class}
      width={props.art.width * props.scale}
      height={props.art.height * props.scale}
      viewBox={`0 0 ${props.art.width} ${props.art.height}`}
      shape-rendering="crispEdges"
      aria-hidden="true"
    >
      <For each={props.art.paths}>{(path) => <path d={path.d} fill={path.fill} />}</For>
    </svg>
  )
}

/** The deep sea behind the worker: light from above, kelp, bubbles and the floor. */
function Sea() {
  const middle = SPLASH_ART.floorMiddle
  return (
    <div class="ef-splash-sea" aria-hidden="true">
      <i class="ef-splash-ray" />
      <i class="ef-splash-ray" />
      <Sprite art={SPLASH_ART.kelpLeft} scale={3} class="ef-splash-kelp ef-splash-left" />
      <Sprite art={SPLASH_ART.kelpRight} scale={3} class="ef-splash-kelp ef-splash-right" />
      <For each={[0, 1, 2, 3, 4, 5]}>{() => <i class="ef-splash-bubble" />}</For>
      <div class="ef-splash-floor">
        <svg width="100%" height={middle.height * 3} shape-rendering="crispEdges">
          <pattern id="ef-splash-sand" width={middle.width * 3} height={middle.height * 3} patternUnits="userSpaceOnUse">
            <g transform="scale(3)">
              <For each={middle.paths}>{(path) => <path d={path.d} fill={path.fill} />}</For>
            </g>
          </pattern>
          <rect width="100%" height={middle.height * 3} fill="url(#ef-splash-sand)" />
        </svg>
        <Sprite art={SPLASH_ART.floorLeft} scale={3} class="ef-splash-left" />
        <Sprite art={SPLASH_ART.floorRight} scale={3} class="ef-splash-right" />
      </div>
    </div>
  )
}

export function LoadingSplash(props: {
  deep: boolean
  firstLaunch: boolean
  platform: Platform
  drawingPaused: boolean
  onDrawStart: () => void
  onDrawEnd: () => void
}) {
  onMount(() => {
    if (!props.drawingPaused) return
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)")

    const start = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return
      props.onDrawStart()

      if (motion.matches) props.onDrawEnd()
    }

    window.addEventListener("focus", start)
    document.addEventListener("visibilitychange", start)
    motion.addEventListener("change", start)
    start()
    onCleanup(() => {
      window.removeEventListener("focus", start)
      document.removeEventListener("visibilitychange", start)
      motion.removeEventListener("change", start)
    })
  })

  const titlebarHeight = () => {
    const zoom = props.platform.webviewZoom?.() ?? 1

    if (props.platform.os === "macos") return `max(36px, ${36 / zoom}px)`

    if (props.platform.os === "windows")
      return `max(36px, env(titlebar-area-height, ${44 / Math.min(Math.max(zoom, 0.25), 1)}px))`

    return "36px"
  }

  return (
    <div
      data-component={props.firstLaunch ? "first-launch-splash" : "startup-splash"}
      class="h-dvh w-screen flex flex-col items-center justify-center gap-4 relative isolate overflow-hidden"
      classList={{
        "bg-v2-background-bg-deep": props.deep,
        "bg-v2-background-bg-base": !props.deep,
      }}
      style={{ "padding-block-start": titlebarHeight() }}
      onAnimationEnd={(event) => {
        if (event.animationName === "startup-inko-in") props.onDrawEnd()
      }}
      data-drawing={props.firstLaunch && props.drawingPaused ? "pending" : "running"}
    >
      <Sea />
      {/* The wake-up is CSS alone and runs while the app loads: the screen goes the moment loading ends. */}
      <div class="ef-splash-creature" aria-hidden="true">
        <Sprite art={SPLASH_ART.asleep} scale={4} class="ef-splash-asleep" />
        <Sprite art={SPLASH_ART.awake} scale={4} class="ef-splash-awake" />
        <Sprite art={SPLASH_ART.happy} scale={4} class="ef-splash-happy" />
        <Sprite art={SPLASH_ART.snore} scale={3} class="ef-splash-snore" />
      </div>
      <div class="ef-splash-name">
        <Splash class="w-[23px] h-[31px]" />
        <span>EF Harness</span>
      </div>
      <p class="ef-splash-lines text-[13px]">
        <span class="ef-splash-asleep" aria-hidden="true">
          Starting…
        </span>
        <span class="ef-splash-awake" aria-hidden="true">
          Connecting…
        </span>
        <span class="ef-splash-happy">Opening your projects…</span>
      </p>
    </div>
  )
}
