// F20: an update that is downloaded waits while an EF build is active. This module only decides; platform.ts polls it.

export type InstallDecision = "install" | "park"

/** An update installs only when no build is active. An unknown build count parks the update. */
export function installDecision(input: { readonly activeBuilds: number | undefined }): InstallDecision {
  if (input.activeBuilds === undefined) return "park"

  return input.activeBuilds > 0 ? "park" : "install"
}

// EF Harness: an update that is ready this soon after launch installs at once, before much work has started.
const LAUNCH_INSTALL_MS = 120_000

/** Whether a downloaded update restarts the app right away instead of waiting for it to be closed. */
export function installsAtLaunch(input: {
  /** The Settings preference; off means the app never restarts on its own. */
  readonly automatic: boolean
  readonly version: string
  /** The version a launch already tried. One try each, so a failing install cannot restart the app forever. */
  readonly triedVersion: string
  readonly elapsedMs: number
  readonly activeBuilds: number | undefined
}): boolean {
  if (!input.automatic || input.version === input.triedVersion || input.elapsedMs > LAUNCH_INSTALL_MS) return false

  return installDecision(input) === "install"
}

/** The small notice shown while an update is parked. */
export function parkNotice(version: string): string {
  return `Update ${version} is ready and installs when no build is running.`
}
