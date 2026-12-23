/** Whether this window can reach harnessd. While offline everything on screen is as old as `lastUpdateAtMs`. */
export interface LinkState {
  readonly offline: boolean;
  readonly lastUpdateAtMs: number | null;
  /** Connected, but harnessd could not read the project: what it said. */
  readonly problem?: string | null;
}

export function reconnectText(lastUpdateAtMs: number | null, nowMs: number): string {
  if (lastUpdateAtMs === null) return "Not connected to the EF backend yet. Trying again…";
  const seconds = Math.max(0, Math.round((nowMs - lastUpdateAtMs) / 1000));
  if (seconds < 60) return `Reconnecting… last update ${String(seconds)} second${seconds === 1 ? "" : "s"} ago`;
  const minutes = Math.floor(seconds / 60);
  return `Reconnecting… last update ${String(minutes)} minute${minutes === 1 ? "" : "s"} ago`;
}
