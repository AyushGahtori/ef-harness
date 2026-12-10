import { chatTargetChip, parseSelectTarget, type SelectTarget, type SelectTargetKind } from "../chat-target.js";

/**
 * The folder a project's embed belongs to. An embed that follows the foreground (no project id) means the foreground
 * session's folder; a project id means the folder of the status that carries it, and none when no folder is connected.
 */
export function folderForProject(
  projectId: string | null,
  foreground: string | undefined,
  statuses: readonly { readonly projectId: string | null; readonly directory: string }[],
): string | undefined {
  if (projectId === null) return foreground;
  return statuses.find((status) => status.projectId === projectId)?.directory;
}

/** The composer pill for a held target: the chip's text, its icon, and its tooltip (the full label). */
export function chatChipPillView(target: SelectTarget): {
  readonly label: string;
  readonly icon: "dot-grid" | "monitor";
  readonly title: string;
} {
  const chip = chatTargetChip(target);
  return { label: chip.label, icon: chip.icon === "canvas_node" ? "dot-grid" : "monitor", title: chip.title };
}

/**
 * The window's view of the chat target (P1.3). It knows which folder and project the target belongs to, so the chip
 * shows only in that session, and it keeps the server part's copy in step: every change is sent in order, so the
 * server ends with the same target the window shows.
 *
 * A selection whose sync fails shows no chip and raises no error: the chip only ever shows what the server holds.
 */
export interface ChatTargetSync {
  point(directory: string, target: SelectTarget): Promise<void>;
  clear(directory: string): Promise<void>;
}

interface Held {
  readonly directory: string;
  readonly projectId: string | null;
  readonly target: SelectTarget;
}

/**
 * The window's handler for an embed's `selectTarget` event (the Electron-main part has already checked the message). The
 * target belongs to the folder of its project; when no folder is connected for that project (for example the Preview
 * with no running app), nothing is shown and nothing is raised.
 */
export function applySelectEvent(
  chatTarget: WindowChatTarget,
  directoryFor: (projectId: string | null) => string | undefined,
  event: { readonly projectId: string | null; readonly target: unknown },
): boolean {
  const target = parseSelectTarget(event.target);
  if (!target) return false;
  const directory = directoryFor(event.projectId);
  if (directory === undefined) return false;
  chatTarget.point(directory, event.projectId, target);
  return true;
}

export class WindowChatTarget {
  private held: Held | null = null;
  private seq = 0;
  private queue: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly sync: ChatTargetSync) {}

  /** The target to show in this session's folder and project; null when none, or it belongs to another project. */
  shownFor(directory: string | undefined, projectId: string | null): SelectTarget | null {
    const held = this.held;
    if (held === null || directory === undefined || held.directory !== directory) return null;
    if (projectId !== null && held.projectId !== null && held.projectId !== projectId) return null;
    return held.target;
  }

  /** A selection: it replaces the held target, in this folder. */
  point(directory: string, projectId: string | null, target: SelectTarget): void {
    const seq = (this.seq += 1);
    const previous = this.held;
    this.held = { directory, projectId, target };
    this.emit();
    if (previous !== null && previous.directory !== directory) this.enqueueClear(previous.directory);
    this.enqueue(() => this.sync.point(directory, target), () => {
      if (this.seq !== seq || this.held === null || this.held.target !== target) return;
      this.held = null;
      this.emit();
    });
  }

  /** The chip's ×, or the project changing under it: the held target is dropped everywhere. */
  clear(): void {
    const held = this.held;
    if (held === null) return;
    this.seq += 1;
    this.held = null;
    this.emit();
    this.enqueueClear(held.directory);
  }

  /** The source of the held target (a Canvas node, or a Preview element) went away: drop it, if it is still the held one. */
  gone(projectId: string | null, kind: SelectTargetKind, id: string): void {
    const held = this.held;
    if (held === null || held.target.kind !== kind || held.target.id !== id) return;
    if (projectId !== null && held.projectId !== null && held.projectId !== projectId) return;
    this.clear();
  }

  /** A session switch: a target that belongs to another folder is dropped. */
  switchTo(directory: string | undefined): void {
    const held = this.held;
    if (held === null || held.directory === directory) return;
    this.clear();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private enqueueClear(directory: string): void {
    this.enqueue(() => this.sync.clear(directory));
  }

  /** Runs syncs one after another; a failed one calls `onFailure`, and the next still runs. */
  private enqueue(run: () => Promise<void>, onFailure?: () => void): void {
    this.queue = this.queue.then(run).catch(() => {
      onFailure?.();
    });
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
