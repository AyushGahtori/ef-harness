import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";

/**
 * Shell asks a build's agent raised, shown as Allow once / Deny cards. The daemon emits `build.permission_requested` for
 * each ask and `build.permission_decided` once answered; a card also goes when its task ends (accepted, failed, blocked)
 * or the build pauses or stops, because the daemon then denies the ask and no answer would be accepted.
 */
export interface PermissionCardView {
  readonly attemptId: string;
  readonly taskId: string;
  readonly requestId: string;
  readonly tool: string;
  readonly detail: string | null;
  readonly requestedAt: number;
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

const TASK_ENDED = new Set(["build.task_accepted", "build.task_failed", "build.task_blocked"]);
const BUILD_HALTED = new Set(["build.paused", "build.stopped"]);

export class PermissionCardStore {
  private readonly cards = new Map<string, PermissionCardView>();

  /** Applies one harnessd event. Returns true when the set of cards changed. */
  apply(event: { readonly type: string; readonly payload?: unknown }): boolean {
    const payload = rec(event.payload);
    if (event.type === "build.permission_requested") {
      const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
      if (requestId.length === 0) return false;
      this.cards.set(requestId, {
        attemptId: typeof payload.attemptId === "string" ? payload.attemptId : "",
        taskId: typeof payload.taskId === "string" ? payload.taskId : "",
        requestId,
        tool: typeof payload.tool === "string" ? payload.tool : "a command",
        detail: typeof payload.detail === "string" && payload.detail.length > 0 ? payload.detail : null,
        requestedAt: typeof payload.requestedAt === "number" ? payload.requestedAt : Date.now(),
      });
      return true;
    }
    if (event.type === "build.permission_decided") {
      const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
      return this.cards.delete(requestId);
    }
    if (TASK_ENDED.has(event.type)) {
      const taskId = typeof payload.taskId === "string" ? payload.taskId : "";
      let changed = false;
      for (const [requestId, card] of this.cards) {
        if (card.taskId === taskId) {
          this.cards.delete(requestId);
          changed = true;
        }
      }
      return changed;
    }
    if (BUILD_HALTED.has(event.type) && this.cards.size > 0) {
      this.cards.clear();
      return true;
    }
    return false;
  }

  /** Drops a card the daemon no longer accepts (its attempt ended before the answer arrived). */
  forget(requestId: string): boolean {
    return this.cards.delete(requestId);
  }

  list(): PermissionCardView[] {
    return [...this.cards.values()];
  }
}

export interface PermissionCardPorts {
  projectId(): string | null;
  emit(cards: readonly PermissionCardView[]): void;
}

/** Feeds the card store from the folder's event stream and tells the GUI whenever the set changes. */
export class PermissionCardWatcher {
  readonly store = new PermissionCardStore();
  private readonly listener = (event: HarnessdEvent): void => {
    const projectId = this.ports.projectId();
    if (projectId === null || event.projectId !== projectId) return;
    if (this.store.apply(event)) this.ports.emit(this.store.list());
  };

  constructor(
    private readonly client: HarnessdClient,
    private readonly ports: PermissionCardPorts,
  ) {}

  start(): void {
    this.client.on("event", this.listener);
  }

  stop(): void {
    this.client.off("event", this.listener);
  }
}

/** The daemon's answer to an ask that is no longer pending is `no live permission relay` or `no pending permission request`. */
export function isStaleAnswer(message: string): boolean {
  return /no live permission relay|no pending permission request/.test(message);
}
