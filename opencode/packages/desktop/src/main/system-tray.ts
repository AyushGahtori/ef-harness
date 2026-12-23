// F11: system tray + close-to-tray for the EF Harness desktop main process. Installed by src/main/lifecycle/index.ts
// after the first window exists. Closing the window hides it to the tray; harnessd and its builds keep running.
// The status line, Pause all and the Quit confirmation read harnessd's real state (harnessd-status.ts).
import path from "node:path"
import { app, dialog, Menu, nativeImage, Tray } from "electron"
import type { BrowserWindow } from "electron"
import { harnessdLocation, startHarnessdMonitor, type BackendSnapshot } from "./harnessd-status"

export const HIDDEN_TRAY_ARG = "--hidden-tray"
export const DEEP_LINK_PREFIX = "ef-harness://"
const DEEP_LINK_RE = /^[a-z][a-z0-9+.-]*:\/\//i
const TRAY_ICON_FILE = "icon.png"

/** "Backend offline", or the parts that apply: "Building N tasks", "Needs you N", joined; "Idle" when neither. */
export function trayStatusLine(activity: BackendSnapshot): string {
  if (activity.state === "offline") return "Backend offline"
  const parts: string[] = []
  if (activity.building) {
    if (activity.activeWorkers === 0) parts.push("Building")
    else parts.push("Building " + String(activity.activeWorkers) + (activity.activeWorkers === 1 ? " task" : " tasks"))
  }
  if (activity.needsYou > 0) parts.push("Needs you " + String(activity.needsYou))
  return parts.length > 0 ? parts.join(" · ") : "Idle"
}

export interface TrayMenuItem {
  readonly id: "status" | "open" | "pause-all" | "quit"
  readonly label: string
  readonly enabled: boolean
}

export function trayMenuItems(activity: BackendSnapshot): readonly TrayMenuItem[] {
  return [
    { id: "status", label: trayStatusLine(activity), enabled: false },
    { id: "open", label: "Open EF Harness", enabled: true },
    { id: "pause-all", label: "Pause all", enabled: activity.state === "online" && activity.building },
    { id: "quit", label: "Quit", enabled: true },
  ]
}

export type WindowCloseDecision = { readonly kind: "hide-to-tray" } | { readonly kind: "close" }

/** Closing the window never stops harnessd or a build. Only an explicit Quit lets the window close. */
export function decideWindowClose(input: { readonly quitRequested: boolean }): WindowCloseDecision {
  return input.quitRequested ? { kind: "close" } : { kind: "hide-to-tray" }
}

export const QUIT_CHOICES = ["keep-building-in-tray", "pause-safely-and-quit", "cancel"] as const
export type QuitChoice = (typeof QUIT_CHOICES)[number]

export type QuitDecision =
  | { readonly kind: "quit" }
  | { readonly kind: "confirm"; readonly title: "Quit while building?"; readonly choices: typeof QUIT_CHOICES }

/** Quit asks first only while a build runs. An unreachable harnessd has no build to protect. */
export function decideQuit(activity: BackendSnapshot): QuitDecision {
  if (activity.state === "offline" || !activity.building) return { kind: "quit" }
  return { kind: "confirm", title: "Quit while building?", choices: QUIT_CHOICES }
}

export interface LaunchArgs {
  readonly projectPath: string | null
  readonly deepLink: string | null
  readonly hiddenTray: boolean
}

/** Parses launch arguments: ef [dir] passes --project <dir>, and an ef-harness:// URL is kept as a deep link. */
export function parseLaunchArgs(argv: readonly string[]): LaunchArgs {
  let projectPath: string | null = null
  let deepLink: string | null = null
  let hiddenTray = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === undefined) continue
    if (arg === HIDDEN_TRAY_ARG) {
      hiddenTray = true
      continue
    }
    if (arg === "--project") {
      const next = argv[index + 1]
      if (next !== undefined && !next.startsWith("-")) {
        projectPath = next
        index += 1
      }
      continue
    }
    if (arg.startsWith("--project=")) {
      projectPath = arg.slice("--project=".length)
      continue
    }
    if (DEEP_LINK_RE.test(arg)) deepLink = arg
  }
  return { projectPath, deepLink, hiddenTray }
}

/** The deep link that opens a project folder in the app (packages/app shell deep-links: open-project). */
export function efProjectLink(directory: string): string {
  return DEEP_LINK_PREFIX + "open-project?directory=" + encodeURIComponent(directory)
}

export function trayIconDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, "icons") : path.join(app.getAppPath(), "resources", "icons")
}

export interface SystemTrayOptions {
  readonly window: BrowserWindow
  /** Directory holding the tray icon. */
  readonly iconDir: string
}

export interface SystemTrayHandle {
  refresh(): void
  requestQuit(): Promise<void>
  dispose(): void
}

export function installSystemTray(options: SystemTrayOptions): SystemTrayHandle {
  const window = options.window
  let quitRequested = false
  let tray: Tray | null = null
  // The monitor reads harnessd over its named pipe; it reports each change, so the menu is rebuilt only when needed.
  const monitor = startHarnessdMonitor({ location: harnessdLocation(), onChange: () => refresh() })

  const restore = (): void => {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }

  const iconFor = (): ReturnType<typeof nativeImage.createFromPath> =>
    nativeImage.createFromPath(path.join(options.iconDir, TRAY_ICON_FILE))

  const showError = async (title: string, error: unknown): Promise<void> => {
    await dialog.showMessageBox(window, {
      type: "error",
      title,
      message: title,
      detail: error instanceof Error ? error.message : String(error),
    })
  }

  const requestQuit = async (): Promise<void> => {
    const decision = decideQuit(monitor.snapshot())
    if (decision.kind === "quit") {
      quitRequested = true
      app.quit()
      return
    }
    const result = await dialog.showMessageBox(window, {
      type: "question",
      title: decision.title,
      message: decision.title,
      detail: "A build is still running. Choose what happens to it.",
      buttons: ["Keep building in tray", "Pause safely & Quit", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    })
    const choice: QuitChoice = decision.choices[result.response] ?? "cancel"
    if (choice === "keep-building-in-tray") {
      window.hide()
      return
    }
    if (choice === "pause-safely-and-quit") {
      try {
        await monitor.pauseAll()
      } catch (error) {
        // The builds are still running, so the app stays open.
        await showError("Could not pause the builds", error)
        return
      }
      quitRequested = true
      app.quit()
    }
  }

  const refresh = (): void => {
    const activity = monitor.snapshot()
    if (tray === null) {
      tray = new Tray(iconFor())
      tray.on("click", restore)
      tray.on("double-click", restore)
    } else {
      tray.setImage(iconFor())
    }
    tray.setToolTip("EF Harness: " + trayStatusLine(activity))
    tray.setContextMenu(
      Menu.buildFromTemplate(
        trayMenuItems(activity).map((item) => ({
          label: item.label,
          enabled: item.enabled,
          click: (): void => {
            if (item.id === "open") restore()
            else if (item.id === "pause-all") {
              monitor.pauseAll().catch((error: unknown) => showError("Could not pause the builds", error))
            } else if (item.id === "quit") void requestQuit()
          },
        })),
      ),
    )
  }

  window.on("close", (event) => {
    if (decideWindowClose({ quitRequested }).kind === "hide-to-tray") {
      event.preventDefault()
      window.hide()
    }
  })

  app.on("before-quit", () => {
    quitRequested = true
  })

  refresh()

  return {
    refresh,
    requestQuit,
    dispose(): void {
      monitor.stop()
      tray?.destroy()
      tray = null
    },
  }
}
