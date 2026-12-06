import type { LiveActivityEvent } from "../diagnostics/live-activity.js";

/** Saved thinking is a recovery aid, not a transcript, so only the most recent part is kept. */
export const MAX_SAVED_THINKING_CHARS = 32_768;
export const CHECKPOINT_EVERY_MS = 1_000;
export const CHECKPOINT_EVERY_CHARS = 2_048;

export interface CheckpointSink {
  checkpoint(opId: string, patch: { readonly thinking: string }): void;
}

interface Tracked {
  readonly opId: string;
  thinking: string;
  unsaved: number;
  lastSavedAt: number;
}

/**
 * Keeps live thinking of the streaming assistant turn in `chat_turns` (every ~1 s or 2 KB), so a crash mid-reply
 * leaves what the model had reasoned so far. High-frequency deltas stay out of the event outbox as before; this only
 * writes the one streaming row.
 */
export class ThinkingCheckpointer {
  private readonly byProject = new Map<string, Tracked>();

  constructor(
    private readonly sink: CheckpointSink,
    private readonly now: () => number = () => Date.now(),
  ) {}

  begin(projectId: string, opId: string): void {
    this.byProject.set(projectId, { opId, thinking: "", unsaved: 0, lastSavedAt: this.now() });
  }

  end(projectId: string, opId: string): void {
    const tracked = this.byProject.get(projectId);
    if (!tracked || tracked.opId !== opId) return;
    this.flush(tracked);
    this.byProject.delete(projectId);
  }

  onActivity(event: LiveActivityEvent): void {
    if (event.type !== "model.thinking.delta") return;
    const delta = event.payload.textDelta;
    if (delta.length === 0) return;
    const tracked = this.byProject.get(event.payload.projectId);
    if (!tracked) return;
    tracked.thinking = (tracked.thinking + delta).slice(-MAX_SAVED_THINKING_CHARS);
    tracked.unsaved += delta.length;
    if (tracked.unsaved >= CHECKPOINT_EVERY_CHARS || this.now() - tracked.lastSavedAt >= CHECKPOINT_EVERY_MS) {
      this.flush(tracked);
    }
  }

  private flush(tracked: Tracked): void {
    if (tracked.unsaved === 0) return;
    tracked.unsaved = 0;
    tracked.lastSavedAt = this.now();
    try {
      this.sink.checkpoint(tracked.opId, { thinking: tracked.thinking });
    } catch {
      // A failed checkpoint must never stall the model stream; the next one retries.
    }
  }
}
