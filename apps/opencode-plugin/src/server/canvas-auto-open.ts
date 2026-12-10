import type { HarnessdEvent } from "./harnessd/client.js";

/**
 * Opens the Canvas panel by itself when the architecture is ready (BUG-020), once per run, and only for live events.
 *
 * Replay: when the pipe reconnects, harnessd resends the stored events the plugin missed (`events.subscribe` with
 * `since_seq`). The caller passes `live` = `!client.catchingUp`: the client flags the subscribe batch that replays them,
 * so a replayed event is never taken as news.
 */

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

export interface CanvasAutoOpenDeps {
  /** Opens a panel in this folder's window (the same path as `/canvas`). */
  readonly open: (panel: "canvas") => void;
  /** Whether the event belongs to this folder's project. */
  readonly accepts: (event: HarnessdEvent) => boolean;
}

export class CanvasAutoOpen {
  private readonly opened = new Set<string>();

  constructor(private readonly deps: CanvasAutoOpenDeps) {}

  /**
   * Opens the Canvas for an architecture-ready event: `pipeline.stage` architecture complete, or `canvas.architecture.published`.
   * `live` is false for a replayed event (the client's `catchingUp`). Returns true when it opened the panel.
   */
  onEvent(event: HarnessdEvent, live: boolean): boolean {
    if (!live || !this.deps.accepts(event)) return false;
    const payload = rec(event.payload);
    const ready =
      (event.type === "pipeline.stage" && payload.stage === "architecture" && payload.status === "complete") ||
      event.type === "canvas.architecture.published";
    if (!ready) return false;
    // One open per run: the run's work item, or the revision, names it; a project id is the fallback when neither is present.
    const ids = [text(payload.workItemId), text(payload.revisionId)].filter((id): id is string => id !== null);
    const keys = ids.length > 0 ? ids : [`project:${text(event.projectId) ?? text(payload.projectId) ?? ""}`];
    if (keys.some((key) => this.opened.has(key))) return false;
    for (const key of keys) this.opened.add(key);
    this.deps.open("canvas");
    return true;
  }
}
