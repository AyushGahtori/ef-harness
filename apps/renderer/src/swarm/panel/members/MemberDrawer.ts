import { createElement as h } from "react";
import type { SwarmModel } from "../../store/model.js";
import { memberDetail, displayStatus, ROLE_LABEL, WORKER_STATUS_WORD, workerTaskTitle, workerTone } from "../../store/selectors.js";
import { Avatar } from "../common/Avatar.js";
import { Clamp } from "../common/Clamp.js";
import { StatusDot } from "../common/StatusDot.js";
import { formatAgo } from "../format.js";

export interface MemberDrawerProps {
  readonly model: SwarmModel;
  readonly workerId: string;
  readonly onBack: () => void;
  readonly now?: number;
}

/**
 * The member drawer: owned files, task history, token and cost receipts, and the last 20 actions (spec §4.3).
 * Fields the event contract does not carry yet say so in plain words instead of showing a made-up value.
 */
export function MemberDrawer(props: MemberDrawerProps) {
  const detail = memberDetail(props.model, props.workerId);
  if (detail === null) {
    return h(
      "div",
      { className: "swarm-stack", "data-tab-content": "member" },
      h("button", { type: "button", className: "swarm-link", onClick: props.onBack }, "← All members"),
      h("p", { className: "swarm-muted", role: "status" }, "This worker was removed from the run."),
    );
  }
  const { worker } = detail;
  const status = displayStatus(worker);
  const now = props.now ?? Date.now();
  return h(
    "div",
    { className: "swarm-stack", "data-tab-content": "member" },
    h("button", { type: "button", className: "swarm-link", onClick: props.onBack }, "← All members"),
    h(
      "section",
      { className: "swarm-card swarm-drawer-head", "aria-labelledby": "swarm-drawer-title" },
      h(Avatar, { seed: worker.id, hueSlot: worker.hueSlot, size: 48 }),
      h(
        "div",
        { className: "swarm-row-body" },
        h("h3", { className: "swarm-card-title", id: "swarm-drawer-title" }, `@${worker.handle}`),
        h("p", { className: "swarm-muted" }, `${ROLE_LABEL[worker.role]} · `, h("span", { className: "swarm-mono" }, worker.model)),
        h(StatusDot, { tone: workerTone(status), word: WORKER_STATUS_WORD[status] }),
        h(Clamp, { text: workerTaskTitle(props.model, worker), lines: 2, tag: "p", className: "swarm-muted" }),
      ),
    ),
    h(
      "section",
      { className: "swarm-card", "aria-labelledby": "swarm-drawer-files" },
      h("h3", { className: "swarm-overline", id: "swarm-drawer-files" }, "Owned files"),
      h("p", { className: "swarm-muted" }, "The daemon does not report owned files for a worker yet."),
    ),
    h(
      "section",
      { className: "swarm-card", "aria-labelledby": "swarm-drawer-history" },
      h("h3", { className: "swarm-overline", id: "swarm-drawer-history" }, "Task history"),
      detail.tasks.length === 0
        ? h("p", { className: "swarm-muted" }, "No finished tasks yet.")
        : h(
            "ul",
            { className: "swarm-list" },
            ...detail.tasks.map((task) =>
              h(
                "li",
                { key: `${task.kind}:${task.taskId}:${String(task.at)}`, className: "swarm-row" },
                h(StatusDot, {
                  tone: task.kind === "completed" ? "green" : "red",
                  word: task.kind === "completed" ? "Done" : "Failed",
                }),
                h(
                  "div",
                  { className: "swarm-row-body" },
                  h(Clamp, { text: task.text, lines: 2, tag: "p" }),
                  h("p", { className: "swarm-muted swarm-mono" }, `${task.taskId} · ${formatAgo(now, task.at)}`),
                ),
              ),
            ),
          ),
    ),
    h(
      "section",
      { className: "swarm-card", "aria-labelledby": "swarm-drawer-receipts" },
      h("h3", { className: "swarm-overline", id: "swarm-drawer-receipts" }, "Token and cost receipts"),
      h("p", { className: "swarm-muted" }, `Per-member spend is not in the event contract yet. Context hand-offs received: ${String(detail.handoffs)}.`),
    ),
    h(
      "section",
      { className: "swarm-card", "aria-labelledby": "swarm-drawer-actions" },
      h("h3", { className: "swarm-overline", id: "swarm-drawer-actions" }, "Last 20 actions"),
      detail.actions.length === 0
        ? h("p", { className: "swarm-muted" }, "No actions yet.")
        : h(
            "ol",
            { className: "swarm-list swarm-actions" },
            ...detail.actions.map((action) =>
              h(
                "li",
                { key: String(action.seq), className: "swarm-row" },
                h("span", { className: "swarm-mono swarm-verb" }, action.verb),
                h(Clamp, { text: action.object, lines: 1, className: "swarm-row-body" }),
                h("span", { className: "swarm-muted" }, formatAgo(now, action.at)),
              ),
            ),
          ),
    ),
  );
}
