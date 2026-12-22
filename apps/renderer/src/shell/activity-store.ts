import { ActivityItemSchema, type ActivityItem } from "@ef-harness/shared-contracts/packets/activity.js";

const KEEP = 500;

/**
 * The feed of one project, kept apart from the screen state so a new line does not redraw the tabs.
 * History (`activity.since`) and live lines (`activity.item`) may arrive in either order; ids settle it.
 */
export class ActivityStore {
  private items: readonly ActivityItem[] = [];
  private projectId = "";
  /** When the run last said anything; used to tell "working" from "gone quiet". Not screen state. */
  lastEventAt: number | null = null;
  private readonly listeners = new Set<() => void>();

  snapshot = (): readonly ActivityItem[] => this.items;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Empties the feed when another project is shown. */
  show(projectId: string): void {
    if (projectId === this.projectId) return;
    this.projectId = projectId;
    this.items = [];
    this.lastEventAt = null;
    this.emit();
  }

  /** Adds one live line or a page of history. */
  add(projectId: string, incoming: readonly unknown[]): void {
    if (projectId !== this.projectId) return;
    const byId = new Map(this.items.map((item) => [item.id, item]));
    let added = false;
    for (const raw of incoming) {
      const parsed = ActivityItemSchema.safeParse(raw);
      if (!parsed.success || byId.has(parsed.data.id)) continue;
      byId.set(parsed.data.id, parsed.data);
      added = true;
    }
    if (!added) return;
    this.items = [...byId.values()].sort((a, b) => a.id - b.id).slice(-KEEP);
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
