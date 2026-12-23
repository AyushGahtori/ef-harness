import { dialog, type BrowserWindow } from "electron"
import { callHarnessd, harnessdLocation, pauseActiveProjects, summarizeBackend, type BackendSnapshot } from "../harnessd-status"
import { createExitGuard, type ExitChoice } from "./ef-exit"

const STOP_WAIT_MS = 30_000
const STOP_POLL_MS = 500

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** The quit guard wired to the real harnessd pipe and an Electron dialog. */
export function createEfExitGuard(input: {
  readonly parent: () => BrowserWindow | undefined
  readonly quit: () => void
  readonly log: (message: string, error?: unknown) => void
}) {
  const location = harnessdLocation()

  const ask = async (building: BackendSnapshot): Promise<ExitChoice> => {
    const what = building.projectName.length > 0 ? `"${building.projectName}"` : "A project"
    const options: Electron.MessageBoxOptions = {
      type: "question",
      message: `${what} is building (${building.activeWorkers} worker${building.activeWorkers === 1 ? "" : "s"} active).`,
      detail:
        "Keep it running: only this app closes and the build continues in the background.\n" +
        "Pause and close: the build is paused at a safe point and everything closes. You can resume it next time.",
      buttons: ["Keep running in the background", "Pause and close", "Cancel"],
      defaultId: 2,
      cancelId: 2,
      noLink: true,
    }
    const parent = input.parent()
    const result = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)).catch(() => ({ response: 2 }))
    return result.response === 0 ? "keep" : result.response === 1 ? "pause" : "cancel"
  }

  const stopDaemon = async () => {
    await callHarnessd(location, "daemon.shutdown", {}, `exit-${Date.now()}`)
    const until = Date.now() + STOP_WAIT_MS
    // The pipe goes away once the daemon has checkpointed and exited.
    while (Date.now() < until) {
      const alive = await callHarnessd(location, "daemon.status", {}).then(
        () => true,
        () => false,
      )
      if (!alive) return
      await sleep(STOP_POLL_MS)
    }
  }

  return createExitGuard({
    summary: () => callHarnessd(location, "projects.summary", {}).then(summarizeBackend),
    ask,
    pauseAll: async () => void (await pauseActiveProjects(location)),
    stopDaemon,
    quit: input.quit,
    log: input.log,
  })
}
