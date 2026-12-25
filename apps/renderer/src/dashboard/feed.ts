// Filtering and grouping of the activity list, apart from how it is drawn.
import type { ActivityItem } from "@ef-harness/shared-contracts";

export const FEED_FILTERS = ["All", "Problems", "Files", "Checks", "Models"] as const;
export type FeedFilter = (typeof FEED_FILTERS)[number];

export interface FeedRow {
  /** Newest item of the row. */
  readonly item: ActivityItem;
  readonly text: string;
  /** The calls a grouped row stands for, oldest first; empty for a single line. */
  readonly members: readonly ActivityItem[];
}

/** A task title can run to a whole paragraph of requirements; a name is its first sentence, cut at a word. */
export function shortName(title: string, max = 70): string {
  const first = (title.split(/\.\s|\n/, 1)[0] ?? "").trim();
  if (first.length <= max) return first;
  const cut = first.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** History lines carry task ids; where the board knows a task's title, the line shows the title instead. */
export function withTaskNames(text: string, names: ReadonlyMap<string, string>): string {
  let out = text;
  // Longest first, so an id that begins another id cannot take its place.
  for (const [id, title] of [...names].sort((a, b) => b[0].length - a[0].length)) {
    if (!out.includes(id)) continue;
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(?:\\b[Tt]ask )?(?<![\\w-])${escaped}(?![\\w-])`, "g"), () => shortName(title));
  }
  return out;
}

function shown(item: ActivityItem, filter: FeedFilter): boolean {
  if (item.hidden) return false;
  if (filter === "Problems") return item.status === "failed" || item.status === "rejected" || item.kind === "problem";
  if (filter === "Files") return item.kind === "file";
  if (filter === "Checks") return item.kind === "check";
  if (filter === "Models") return item.kind === "model";
  return true;
}

/** What a model line was for: the words in brackets, without the "fix N problems" part. */
function subject(item: ActivityItem): string | null {
  const match = /\(([^()]+?)(?: · fix \d+ problems?)?\)\.?(?: Asking again\.)?$/.exec(item.text) ?? /^Asking the (?:model|AI): (.+?)(?: · fix \d+ problems?)?$/.exec(item.text);
  return match?.[1] ?? null;
}

/** Newest first. Repeated model calls and verdicts for one subject, back to back, become one row. */
export function feedRows(items: readonly ActivityItem[], filter: FeedFilter): readonly FeedRow[] {
  const runs: Array<{ key: string | null; items: ActivityItem[] }> = [];
  for (const item of items) {
    if (!shown(item, filter)) continue;
    const about = item.kind === "model" || item.kind === "check" ? subject(item) : null;
    const key = about === null ? null : `${item.stage}:${about}`;
    const last = runs.at(-1);
    if (key !== null && last?.key === key) last.items.push(item);
    else runs.push({ key, items: [item] });
  }
  const rows: FeedRow[] = [];
  for (const run of runs) {
    const calls = run.items.filter((item) => item.kind === "model" && item.status !== "started").length;
    const newest = run.items.at(-1)!;
    if (calls < 2) {
      for (const item of run.items) rows.push({ item, text: item.text, members: [] });
      continue;
    }
    const rejected = run.items.filter((item) => item.status === "rejected").length;
    const about = run.key!.slice(run.key!.indexOf(":") + 1);
    const name = `${about.charAt(0).toUpperCase()}${about.slice(1)}`;
    rows.push({
      item: newest,
      text: [name, `${String(calls)} calls`, rejected > 0 ? `${String(rejected)} rejected` : null].filter(Boolean).join(" · "),
      members: run.items,
    });
  }
  return rows.reverse();
}
