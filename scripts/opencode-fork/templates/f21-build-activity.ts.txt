import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// F21: the daemon rewrites this file every few seconds with the number of builds running. The updater
// reads it to park an update. A missing, unreadable or stale file means no build is running.
export const ACTIVITY_STALE_MS = 10_000

export function activityFile(env: NodeJS.ProcessEnv): string {
  return env.EF_BUILD_ACTIVITY_FILE || join(homedir(), ".local", "state", "ef-harness", "build-activity.json")
}

export function activeBuildCount(file: string, now: number): number {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"))
    if (typeof value !== "object" || value === null) return 0
    const { active, builds, at } = value as { active?: unknown; builds?: unknown; at?: unknown }
    if (typeof at !== "number" || now - at > ACTIVITY_STALE_MS) return 0
    if (typeof builds === "number") return builds
    return active === true ? 1 : 0
  } catch {
    return 0
  }
}
