// Re-reads the architecture snapshot when the daemon says a diagram for the shown project was published (BUG-020 step 4,
// BUG-023). Two events mean "the architecture changed": `canvas.architecture.published`, and `pipeline.stage` for the
// architecture stage completing. Bursts are coalesced: the refresh fires once, 500 ms after the last trigger.
import type { DaemonEvent } from "../shell/types.js";

export const ARCHITECTURE_REFRESH_DEBOUNCE_MS = 500;

export interface ArchitectureRefreshOptions {
  /** The project the Canvas is showing, or null when none is shown yet. Events for any other project are ignored. */
  readonly shownProjectId: () => string | null;
  readonly refresh: () => void;
  readonly debounceMs?: number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export interface ArchitectureRefresh {
  /** Feed every daemon event; returns true when the event counts as an architecture change for the shown project. */
  handle(event: DaemonEvent): boolean;
  dispose(): void;
}

/** True when the event says the architecture or live build state of `projectId` changed. */
export function isArchitectureChange(event: DaemonEvent, projectId: string): boolean {
  if (!isRecord(event.payload)) return false;
  if (event.payload.projectId !== projectId) return false;
  if (
    event.type === "canvas.architecture.published" ||
    event.type === "task.state_changed" ||
    event.type === "task.updated" ||
    event.type === "build.progress" ||
    event.type === "build.completed"
  ) {
    return true;
  }
  return (
    event.type === "pipeline.stage" &&
    event.payload.stage === "architecture" &&
    event.payload.status === "complete"
  );
}

export function createArchitectureRefresh(options: ArchitectureRefreshOptions): ArchitectureRefresh {
  const debounceMs = options.debounceMs ?? ARCHITECTURE_REFRESH_DEBOUNCE_MS;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let pending: unknown = null;
  let disposed = false;

  return {
    handle(event) {
      if (disposed) return false;
      const shown = options.shownProjectId();
      if (!shown || !isArchitectureChange(event, shown)) return false;
      if (pending !== null) clearTimer(pending);
      pending = setTimer(() => {
        pending = null;
        if (!disposed) options.refresh();
      }, debounceMs);
      return true;
    },
    dispose() {
      disposed = true;
      if (pending !== null) clearTimer(pending);
      pending = null;
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
