import fs from "node:fs";
import path from "node:path";
import { ActivityItemSchema, describeActivity, type ActivityItem, type ActivityNames } from "@ef-harness/shared-contracts";
import { redactChatText } from "../chat/send-chat.js";

export interface ActivityFeedOptions {
  /** The history file of one project, in the EF profile folder; null while the project is not known. */
  readonly fileFor: (projectId: string) => string | null;
  readonly publish: (projectId: string, item: ActivityItem) => void;
  readonly now?: () => number;
  /** The titles of one project's plan, so a line never shows an id. */
  readonly namesFor?: (projectId: string) => ActivityNames | null;
  /** How many lines the file keeps. */
  readonly keep?: number;
}

interface ProjectFeed {
  readonly file: string;
  readonly items: ActivityItem[];
  lines: number;
  nextId: number;
}

/**
 * The history of what a project did, in plain words. A write that fails is dropped: recording never stops a build.
 */
export class ActivityFeed {
  private readonly feeds = new Map<string, ProjectFeed>();

  constructor(private readonly options: ActivityFeedOptions) {}

  record(projectId: string, type: string, payload: unknown): void {
    try {
      const draft = describeActivity(type, payload, this.options.namesFor?.(projectId) ?? {});
      if (!draft) return;
      const feed = this.open(projectId);
      if (!feed) return;
      const clean = {
        ...draft,
        text: redactChatText(draft.text),
        ...(draft.reason ? { reason: redactChatText(draft.reason) } : {}),
        ...(draft.detail ? { detail: redactChatText(draft.detail) } : {}),
      };
      // The same line twice in a row is one line.
      const last = feed.items.at(-1);
      if (last && last.text === clean.text && last.status === clean.status && last.taskId === clean.taskId) return;
      const item: ActivityItem = { ...clean, id: feed.nextId, at: (this.options.now ?? Date.now)() };
      feed.nextId += 1;
      feed.items.push(item);
      const keep = this.options.keep ?? 2_000;
      if (feed.items.length > keep) feed.items.splice(0, feed.items.length - keep);
      this.write(feed, item, keep);
      this.options.publish(projectId, item);
    } catch {
      // Recording is never allowed to break the run it records.
    }
  }

  /** The newest items after `after`, oldest first. */
  since(projectId: string, after = 0, limit = 500): { readonly items: ActivityItem[]; readonly latest: number } {
    const feed = this.open(projectId);
    if (!feed) return { items: [], latest: 0 };
    const items = feed.items.filter((item) => item.id > after).slice(-Math.max(1, Math.min(limit, 2_000)));
    return { items, latest: feed.nextId - 1 };
  }

  private open(projectId: string): ProjectFeed | null {
    const file = this.options.fileFor(projectId);
    if (!file) return null;
    const known = this.feeds.get(projectId);
    if (known && known.file === file) return known;
    const items: ActivityItem[] = [];
    let lines = 0;
    try {
      for (const text of fs.readFileSync(file, "utf8").split("\n")) {
        if (!text) continue;
        lines += 1;
        try {
          const parsed = ActivityItemSchema.safeParse(JSON.parse(text));
          if (parsed.success) items.push(parsed.data);
        } catch {
          // A half-written last line from a crash is skipped.
        }
      }
    } catch {
      // No history yet.
    }
    const feed: ProjectFeed = { file, items: items.slice(-(this.options.keep ?? 2_000)), lines, nextId: (items.at(-1)?.id ?? 0) + 1 };
    this.feeds.set(projectId, feed);
    return feed;
  }

  private write(feed: ProjectFeed, item: ActivityItem, keep: number): void {
    try {
      fs.mkdirSync(path.dirname(feed.file), { recursive: true });
      feed.lines += 1;
      // Append until the file is well past its size, then rewrite it once with only the newest lines.
      if (feed.lines > keep + Math.ceil(keep / 4)) {
        fs.writeFileSync(feed.file, `${feed.items.map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf8");
        feed.lines = feed.items.length;
      } else {
        fs.appendFileSync(feed.file, `${JSON.stringify(item)}\n`, "utf8");
      }
    } catch {
      // Disk full or a locked file: the item still reaches the screen.
    }
  }
}
