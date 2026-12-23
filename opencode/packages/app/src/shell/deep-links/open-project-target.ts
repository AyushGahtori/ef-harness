// EF: `ef <dir>` while the app runs sends an open-project link. A folder that already has a tab must not get another
// draft each time: the launcher used to leave one more "EF Harness project" tab per run. This finds the tab to show.

/** The parts of a tab this needs: a draft carries its directory, a session's directory is in the persisted tab info. */
export type ProjectTabLike = {
  readonly type: "draft" | "session"
  readonly server: string
  readonly directory?: string
}

/** A folder path as one comparable string: one separator, no trailing separator, case ignored (Windows folders). */
export function normalizeDirectory(directory: string): string {
  const slashes = directory.trim().replaceAll("\\", "/").replace(/\/+/g, "/")
  const trimmed = slashes.length > 1 ? slashes.replace(/\/$/, "") : slashes

  return trimmed.toLowerCase()
}

/**
 * The tab an open-project link for `directory` on `server` should show instead of a new draft: the newest draft of that
 * folder, else the newest session tab of it. `infoDirectory` answers the folder of a session tab (undefined when unknown).
 */
export function findProjectTab<T extends ProjectTabLike>(
  tabs: readonly T[],
  server: string,
  directory: string,
  infoDirectory: (tab: T) => string | undefined,
): T | undefined {
  const wanted = normalizeDirectory(directory)
  const same = (tab: T) => {
    const value = tab.type === "draft" ? tab.directory : infoDirectory(tab)

    return value !== undefined && normalizeDirectory(value) === wanted
  }
  const candidates = tabs.filter((tab) => tab.server === server && same(tab))

  return candidates.findLast((tab) => tab.type === "draft") ?? candidates.at(-1)
}
