/** Where the plugin says the backend start stands. `step` is the daemon's own start-up phase, in words. */
export interface BackendReport {
  readonly state: string;
  readonly step?: string;
  readonly reason?: string;
}

/** Whether this window can reach harnessd. While offline everything on screen is as old as `lastUpdateAtMs`. */
export interface LinkState {
  readonly offline: boolean;
  /** Null until the first answer: a first connection, not a lost one. */
  readonly lastUpdateAtMs: number | null;
  /** Connected, but harnessd could not read the project: what it said. */
  readonly problem?: string | null;
  readonly backend?: BackendReport;
}

/** How long with no connection and no new step before the screen says connecting failed. */
export const CONNECT_DEADLINE_MS = 90_000;

/** The words beside the spinner while there is no connection. */
export function connectingText(link: LinkState): string {
  if (link.lastUpdateAtMs !== null) return "Reconnecting";
  const state = link.backend?.state;
  if (state === "ready") return "Loading your project…";
  return link.backend?.step || (state === "starting" || state === "retrying" ? "Starting…" : "Connecting…");
}

/** What the banner says once connecting has really failed; null while it is still worth waiting. */
export function connectionFailure(link: LinkState | undefined, waitedMs: number): { title: string; detail: string } | null {
  if (link?.offline !== true) return null;
  const failed = link.backend?.state === "failed";
  if (!failed) {
    // While the plugin is still starting the backend for the first time, only the plugin says it failed.
    const opening = link.backend?.state === "starting" || link.backend?.state === "retrying";
    if ((opening && link.lastUpdateAtMs === null) || waitedMs < CONNECT_DEADLINE_MS) return null;
  }
  const title = link.lastUpdateAtMs === null ? "EF could not start." : "The connection to EF was lost.";
  const detail = (failed && link.backend?.reason) || `EF has not answered for ${String(Math.round(CONNECT_DEADLINE_MS / 1000))} seconds.`;
  return { title, detail };
}
