import { useMemo, useState, useSyncExternalStore } from "react";
import type { ActivityItem } from "@ef-harness/shared-contracts";
import type { ActivityStore } from "../shell/activity-store.js";
import { FEED_FILTERS, feedRows, withTaskNames, type FeedFilter } from "./feed.js";

const MARKS: Readonly<Record<ActivityItem["status"], { mark: string; word: string }>> = {
  started: { mark: "●", word: "Started" },
  done: { mark: "✓", word: "Done" },
  failed: { mark: "✗", word: "Failed" },
  rejected: { mark: "✗", word: "Rejected" },
  waiting: { mark: "!", word: "Waiting" },
  info: { mark: "○", word: "Note" },
};

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour12: false });

type OpenTask = ((taskId: string) => void) | undefined;

function Line({ item, text, onOpenTask }: { readonly item: ActivityItem; readonly text: string; readonly onOpenTask: OpenTask }) {
  const [open, setOpen] = useState(false);
  const detail = [item.reason, item.detail].filter(Boolean).join("\n");
  const { mark, word } = MARKS[item.status];
  return (
    <>
      <span className="ef-feed-time">{clock(item.at)}</span>
      <span className={`ef-feed-mark ${item.status}`} role="img" aria-label={word}>
        {mark}
      </span>
      <span className="ef-feed-text">
        <span>{text}</span>
        {item.taskId && onOpenTask ? (
          <button type="button" className="ef-inline-pill" onClick={() => onOpenTask(item.taskId!)}>
            Open task
          </button>
        ) : null}
        {detail ? (
          <button type="button" className="ef-inline-pill" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Details"}
          </button>
        ) : null}
        {open ? <pre className="ef-error-details">{detail}</pre> : null}
      </span>
    </>
  );
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();

export function ActivityFeed({ store, onOpenTask, offline, names = NO_NAMES }: { readonly store: ActivityStore; readonly onOpenTask?: OpenTask; readonly offline?: boolean; readonly names?: ReadonlyMap<string, string> }) {
  const items = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const [filter, setFilter] = useState<FeedFilter>("All");
  const [openRow, setOpenRow] = useState<number | null>(null);
  const [limit, setLimit] = useState(100);
  const rows = useMemo(() => feedRows(items, filter), [items, filter]);
  return (
    <section className="ef-card ef-feed" aria-label="Activity">
      <div className="ef-feed-head">
        <h3>Activity</h3>
        <div className="ef-feed-filters" role="group" aria-label="Filter activity">
          {FEED_FILTERS.map((name) => (
            <button key={name} type="button" className="ef-chip" aria-pressed={filter === name} onClick={() => setFilter(name)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="ef-muted ef-feed-empty">{offline ? "Activity shows once the EF backend answers." : filter === "All" ? "No activity recorded for this project yet." : `Nothing under ${filter} yet.`}</p>
      ) : (
        <ul className="ef-feed-list">
          {rows.slice(0, limit).map((row) => (
            <li key={row.members[0]?.id ?? row.item.id}>
              <Line item={row.item} text={withTaskNames(row.text, names)} onOpenTask={onOpenTask} />
              {row.members.length > 0 ? (
                <button
                  type="button"
                  className="ef-inline-pill"
                  aria-expanded={openRow === row.members[0]!.id}
                  onClick={() => setOpenRow(openRow === row.members[0]!.id ? null : row.members[0]!.id)}
                >
                  {openRow === row.members[0]!.id ? "Close" : "Open"}
                </button>
              ) : null}
              {row.members.length > 0 && openRow === row.members[0]!.id ? (
                <ul className="ef-feed-list nested">
                  {row.members.map((member) => (
                    <li key={member.id}>
                      <Line item={member} text={withTaskNames(member.text, names)} onOpenTask={onOpenTask} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {rows.length > limit ? (
        <button type="button" className="ef-btn" style={{ marginTop: 10 }} onClick={() => setLimit(limit + 200)}>
          Show older
        </button>
      ) : null}
    </section>
  );
}
