import { memo, useEffect, useRef, useSyncExternalStore } from "react";
import { formatElapsed } from "@ef-harness/shared-contracts/activity-text.js";
import { ActionButton } from "./ActionButton.js";
import { boardModel, laneLabel } from "./board-cards.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { ActivityStore } from "../shell/activity-store.js";
import type { DaemonView } from "../shell/types.js";

interface TaskDrawerProps {
  readonly view: DaemonView;
  readonly activity: ActivityStore;
  readonly taskId: string;
  readonly onClose: () => void;
  readonly onCommand: (command: DashboardCommand) => void;
}

const MARK: Readonly<Record<string, string>> = { done: "✓", failed: "✗", rejected: "✗", waiting: "!", started: "●", info: "○" };

/** One check's whole output, read from harnessd a part at a time. */
function CheckOutput({ view, artifactId, onCommand }: { readonly view: DaemonView; readonly artifactId: string; readonly onCommand: (command: DashboardCommand) => void }) {
  const read = view.taskLogs?.[artifactId];
  if (!read) {
    return (
      <ActionButton view={view} command={`task:log:0:${artifactId}`} onCommand={onCommand}>
        Show full output
      </ActionButton>
    );
  }
  return (
    <>
      <pre className="ef-code-box ef-pre">{read.text.length > 0 ? read.text : "The check printed nothing."}</pre>
      {read.nextOffset !== null ? (
        <ActionButton view={view} command={`task:log:${String(read.nextOffset)}:${artifactId}`} onCommand={onCommand}>
          Show more
        </ActionButton>
      ) : null}
    </>
  );
}

/** The one place a task is read in full. Anything not known shows as "—" or says so. */
export const TaskDrawer = memo(function TaskDrawer({ view, activity, taskId, onClose, onCommand }: TaskDrawerProps) {
  const items = useSyncExternalStore(activity.subscribe, activity.snapshot, activity.snapshot);
  const card = boardModel(view).cards.find((entry) => entry.id === taskId) ?? null;
  const planned = view.plan?.tasks.find((task) => task.taskId === taskId) ?? null;
  const detail = view.taskDetails?.[taskId] ?? null;
  const history = items.filter((item) => item.taskId === taskId);
  const checks = history.filter((item) => item.kind === "check");
  const loadCommand = `task:detail:${taskId}` as const;
  const load = view.actions?.[loadCommand];
  const close = useRef<HTMLButtonElement | null>(null);

  useEffect(() => close.current?.focus(), [taskId]);
  // Read again when the task moves on, so attempts and changes follow the run.
  useEffect(() => onCommand(loadCommand), [loadCommand, card?.state, card?.attempt, onCommand]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const title = card?.title ?? planned?.title ?? taskId;
  const scope = card?.writeScope ?? planned?.writeScope ?? [];

  return (
    <aside className="ef-task-drawer" role="dialog" aria-label={`Task: ${title}`}>
      <div className="ef-task-drawer-head">
        <h3 className="ef-section-title">{title}</h3>
        <button type="button" className="ef-btn" ref={close} onClick={onClose} aria-label="Close task">✕</button>
      </div>

      <section>
        <h4>Goal</h4>
        <dl className="ef-facts">
          <dt>Task</dt>
          <dd>{taskId}</dd>
          <dt>Requirements</dt>
          <dd>{planned?.implementsRequirementIds.join(", ") || "—"}</dd>
          <dt>May change</dt>
          <dd>{scope.length > 0 ? scope.map((file) => <div key={file}>{file}</div>) : "—"}</dd>
        </dl>
      </section>

      <section>
        <h4>Status</h4>
        <dl className="ef-facts">
          <dt>Now</dt>
          <dd>{card ? laneLabel(card.lane) : "—"}</dd>
          <dt>Step</dt>
          <dd>{card?.steps.find((step) => step.state === "now")?.label ?? "—"}</dd>
          <dt>Attempt</dt>
          <dd>{card?.attempt ?? "—"}</dd>
          <dt>Time</dt>
          <dd>{card?.elapsed ?? "—"}</dd>
          <dt>Model</dt>
          <dd>{card?.model ?? "—"}</dd>
          <dt>Cost</dt>
          <dd>{card?.costLabel ?? "—"}</dd>
        </dl>
      </section>

      {card && card.reasons.length > 0 ? (
        <section>
          <h4>Why it waits</h4>
          <ul>{card.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        </section>
      ) : null}

      <section>
        <h4>Attempts</h4>
        {load?.status === "failed" ? <div className="ef-fix-line" role="alert">{load.message}</div> : null}
        {detail === null ? (
          <div className="ef-muted-line">{load?.status === "working" ? "Loading…" : "Not loaded."}</div>
        ) : detail.attempts.length === 0 ? (
          <div className="ef-muted-line">No attempt has started.</div>
        ) : (
          <ol>
            {detail.attempts.map((attempt) => (
              <li key={attempt.attemptId}>
                {attempt.state}
                {attempt.model ? ` · ${attempt.model}` : ""}
                {attempt.startedAt !== null && attempt.endedAt !== null ? ` · ${formatElapsed(attempt.endedAt - attempt.startedAt)}` : ""}
                {attempt.outcome ? <div className="ef-muted-line">{attempt.outcome.startsWith("merged_to_feature:") ? "Merged into the feature." : attempt.outcome}</div> : null}
              </li>
            ))}
          </ol>
        )}
      </section>

      <section>
        <h4>Checks</h4>
        {checks.length === 0 ? (
          <div className="ef-muted-line">No check has run.</div>
        ) : (
          <ul className="ef-check-list">
            {checks.map((item) => (
              <li key={item.id}>
                {MARK[item.status] ?? "○"} {item.text}
                {item.reason ? <div className="ef-muted-line">{item.reason}</div> : null}
                {item.detail ? (
                  <details>
                    <summary>Why it failed</summary>
                    <pre className="ef-code-box ef-pre">{item.detail}</pre>
                  </details>
                ) : null}
                {item.artifactId ? <CheckOutput view={view} artifactId={item.artifactId} onCommand={onCommand} /> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h4>Changes</h4>
        {detail?.diff ? (
          <>
            <div className="ef-muted-line">{detail.diff.files.join(", ")}</div>
            <details>
              <summary>Show the changes</summary>
              <pre className="ef-code-box ef-pre">{detail.diff.text}</pre>
              {detail.diff.truncated ? <div className="ef-muted-line">Only the first part is shown.</div> : null}
            </details>
          </>
        ) : (
          <div className="ef-muted-line">No code changes saved yet.</div>
        )}
      </section>

      <section>
        <h4>Log</h4>
        {history.length === 0 ? (
          <div className="ef-muted-line">No activity recorded for this task.</div>
        ) : (
          <details>
            <summary>{history.length} lines</summary>
            <ul>
              {history.map((item) => (
                <li key={item.id}>
                  <span className="ef-muted-line">{new Date(item.at).toLocaleTimeString([], { hour12: false })}</span> {item.text}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <section>
        <h4>Fix it myself</h4>
        <p className="ef-muted-line">Edit the files yourself, then press this. EF takes the task over from the worker and checks your saved edits.</p>
        <ActionButton view={view} command={`task:humanfix:${taskId}`} onCommand={onCommand}>Check my edits</ActionButton>
      </section>
    </aside>
  );
});
