import type { BackendSnapshot } from "../harnessd-status"

/** What the person chose when a build is running and they quit. */
export type ExitChoice = "keep" | "pause" | "cancel"

export interface ExitGuardDeps {
  /** harnessd's state. Rejects when it cannot be reached. */
  readonly summary: () => Promise<BackendSnapshot>
  /** Asks while a build is running. */
  readonly ask: (building: BackendSnapshot) => Promise<ExitChoice>
  /** Pauses each active project. Best effort: the shutdown below parks whatever is still running. */
  readonly pauseAll: () => Promise<void>
  /** Asks harnessd to checkpoint and exit (daemon.shutdown), and resolves once its pipe is gone or a limit passes. */
  readonly stopDaemon: () => Promise<void>
  readonly quit: () => void
  readonly log: (message: string, error?: unknown) => void
}

/**
 * Quitting the app ends harnessd with it, so the window, its service and the daemon close together.
 * With no build running that happens at once. With one running, the person is asked: keep it running in the
 * background (only the app closes), pause it and close everything, or cancel the quit. A daemon that cannot be
 * reached, or a stop that fails, never traps the person in the app: the quit goes ahead and the failure is logged.
 */
export function createExitGuard(deps: ExitGuardDeps) {
  let state: "idle" | "working" | "approved" = "idle"

  const approve = () => {
    state = "approved"
    deps.quit()
  }

  const run = async () => {
    let snapshot: BackendSnapshot
    try {
      snapshot = await deps.summary()
    } catch {
      return approve() // harnessd is not running: nothing to stop
    }
    if (snapshot.state === "offline") return approve()
    try {
      if (snapshot.building) {
        const choice = await deps.ask(snapshot)
        if (choice === "cancel") {
          state = "idle"
          return
        }
        if (choice === "keep") return approve()
        await deps.pauseAll().catch((error: unknown) => deps.log("pausing before quit failed", error))
      }
      await deps.stopDaemon()
    } catch (error) {
      deps.log("stopping harnessd before quit failed", error)
    }
    approve()
  }

  return {
    /** True while the quit has to wait (checking, asking or stopping). The first call starts the check. */
    holdsQuit(): boolean {
      if (state === "approved") return false
      if (state === "idle") {
        state = "working"
        void run()
      }
      return true
    },
  }
}
