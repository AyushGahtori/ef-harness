import { Splash } from "@opencode/ui/logo"
import type { Platform } from "@opencode/app/desktop"
import { onCleanup, onMount } from "solid-js"
import "./splash.css"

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
      class="h-dvh w-screen flex flex-col items-center justify-center gap-4"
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
      <Splash class="w-[92px] h-[122px]" />
      <p class="text-[13px] text-v2-text-text-muted">Opening your projects…</p>
    </div>
  )
}
