import path from "node:path"
import { app, BrowserWindow, shell } from "electron"
import { nextDesktopZoomLevel, type DesktopMenuAction } from "@opencode/app/desktop-menu"
import { efResourcesRoot } from "../service/ef-runtime-env"
import { setZoomLevel } from "../windows"

export type DesktopMenuActionHandlers = Partial<{
  installCli: () => void
  createWindow: () => void
  relaunch: () => void
}>

export function runDesktopMenuAction(
  win: BrowserWindow | null,
  action: DesktopMenuAction,
  handlers: DesktopMenuActionHandlers = {},
) {
  switch (action) {
    case "app.about":
      app.showAboutPanel()

      return
    case "app.installCli":
      handlers.installCli?.()

      return
    case "app.relaunch":
      handlers.relaunch?.()

      return
    case "window.new":
      handlers.createWindow?.()

      return
    case "window.close":
      win?.close()

      return
    case "window.minimize":
      win?.minimize()

      return
    case "window.toggleMaximize":
      if (win?.isMaximized()) {
        win.unmaximize()

        return
      }

      win?.maximize()

      return
    case "view.reload":
      win?.reload()

      return
    case "view.toggleDevTools":
      win?.webContents.toggleDevTools()

      return
    case "view.resetZoom":
      setZoomLevel(1)

      return
    case "view.zoomIn":
      if (win) setZoomLevel(nextDesktopZoomLevel(win.webContents.getZoomFactor(), "in"))

      return
    case "view.zoomOut":
      if (win) setZoomLevel(nextDesktopZoomLevel(win.webContents.getZoomFactor(), "out"))

      return
    case "view.toggleFullscreen":
      win?.setFullScreen(!win.isFullScreen())

      return
    case "edit.undo":
      win?.webContents.undo()

      return
    case "edit.redo":
      win?.webContents.redo()

      return
    case "edit.cut":
      win?.webContents.cut()

      return
    case "edit.copy":
      win?.webContents.copy()

      return
    case "edit.paste":
      win?.webContents.paste()

      return
    case "edit.delete":
      win?.webContents.delete()

      return
    case "help.thirdPartyLicenses": {
      const file = path.join(efResourcesRoot(), "THIRD_PARTY_LICENSES.md")
      void shell.openPath(file).then((error) => {
        if (error) console.error("[desktop-menu] failed to open third-party licenses", { file, error })
      })

      return
    }
    case "edit.selectAll":
      win?.webContents.selectAll()

      return
  }
}
