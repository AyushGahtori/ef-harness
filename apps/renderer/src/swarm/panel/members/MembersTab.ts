import { createElement as h, useState } from "react";
import type { SwarmModel, WorkerRecord } from "../../store/model.js";
import {
  actionText,
  BUCKET_LABEL,
  BUCKET_ORDER,
  COORDINATOR_HANDLE,
  COORDINATOR_NAME,
  displayStatus,
  isResting,
  liveWorkers,
  memberBuckets,
  workerById,
  workerTaskTitle,
  workerTone,
  WORKER_STATUS_WORD,
  type MemberBucket,
} from "../../store/selectors.js";
import { Avatar } from "../common/Avatar.js";
import { Clamp } from "../common/Clamp.js";
import { StatusDot } from "../common/StatusDot.js";
import type { PanelProps } from "../types.js";
import { MemberDrawer } from "./MemberDrawer.js";

/**
 * Members: a search box, the coordinator pinned at the top, then ACTIVE / WAITING / STANDING BY / FAILED sections
 * with counts. Selecting a row opens the member drawer (spec §4.3).
 */
export function MembersTab(props: PanelProps) {
  const { model, ui, actions } = props;
  const selected = workerById(model, ui.selectedWorkerId);
  if (selected !== null) {
    return h(MemberDrawer, { model, workerId: selected.id, onBack: () => actions.select(null) });
  }
  return h(MemberList, { model, onSelect: actions.select });
}

function MemberList(props: { readonly model: SwarmModel; readonly onSelect: (id: string | null) => void }) {
  const [query, setQuery] = useState("");
  const buckets = memberBuckets(props.model, query);
  const total = liveWorkers(props.model).length;
  return h(
    "div",
    { className: "swarm-stack", "data-tab-content": "members" },
    h("label", { className: "swarm-sr", htmlFor: "swarm-member-search" }, "Search members"),
    h("input", {
      id: "swarm-member-search",
      type: "search",
      className: "swarm-input",
      placeholder: "Search members",
      value: query,
      onChange: (event: { currentTarget: { value: string } }) => {
        setQuery(event.currentTarget.value);
      },
    }),
    h(CoordinatorRow, { model: props.model }),
    total === 0
      ? h("p", { className: "swarm-muted" }, "No workers yet. The coordinator spawns them when work starts.")
      : null,
    ...BUCKET_ORDER.map((bucket) => h(MemberSection, { key: bucket, bucket, rows: buckets[bucket], model: props.model, onSelect: props.onSelect })),
  );
}

/** The coordinator row: pinned, highlighted, and not a member you can drill into (its detail lives on the Head). */
function CoordinatorRow(props: { readonly model: SwarmModel }) {
  const instructionAt = props.model.board.findLast((entry) => entry.from === COORDINATOR_HANDLE)?.at ?? null;
  return h(
    "section",
    { className: "swarm-card swarm-coordinator-row", "aria-label": COORDINATOR_NAME },
    h(Avatar, { seed: "coordinator", hueSlot: 0, size: 28, variant: "head" }),
    h(
      "div",
      { className: "swarm-row-body" },
      h("p", { className: "swarm-row-title" }, COORDINATOR_NAME, " ", h("span", { className: "swarm-muted" }, `@${COORDINATOR_HANDLE}`)),
      h("p", { className: "swarm-muted" }, instructionAt === null ? "Coordinator · no posts yet" : "Coordinator"),
    ),
  );
}

function MemberSection(props: {
  readonly bucket: MemberBucket;
  readonly rows: readonly WorkerRecord[];
  readonly model: SwarmModel;
  readonly onSelect: (id: string | null) => void;
}) {
  const label = BUCKET_LABEL[props.bucket];
  return h(
    "section",
    { className: "swarm-member-section", "aria-labelledby": `swarm-bucket-${props.bucket}` },
    h(
      "h3",
      { className: "swarm-overline", id: `swarm-bucket-${props.bucket}` },
      `${label} `,
      h("span", { className: "swarm-count" }, String(props.rows.length)),
    ),
    props.rows.length === 0
      ? h("p", { className: "swarm-muted" }, "None.")
      : h("ul", { className: "swarm-list" }, ...props.rows.map((worker) => h(MemberRow, { key: worker.id, worker, model: props.model, onSelect: props.onSelect }))),
  );
}

function MemberRow(props: { readonly worker: WorkerRecord; readonly model: SwarmModel; readonly onSelect: (id: string | null) => void }) {
  const { worker, model } = props;
  const status = displayStatus(worker);
  const resting = isResting(worker);
  const action = actionText(worker.lastAction);
  return h(
    "li",
    null,
    h(
      "button",
      {
        type: "button",
        className: "swarm-member",
        title: `@${worker.handle} · ${WORKER_STATUS_WORD[status]} · ${workerTaskTitle(model, worker)}`,
        onClick: () => {
          props.onSelect(worker.id);
        },
        "data-dimmed": resting ? "true" : "false",
      },
      h(
        "span",
        { className: "swarm-member-top" },
        h(Avatar, { seed: worker.id, hueSlot: worker.hueSlot, size: 28, dimmed: resting }),
        h("span", { className: "swarm-handle" }, `@${worker.handle}`),
        h(StatusDot, { tone: workerTone(status), word: WORKER_STATUS_WORD[status] }),
        resting ? h("span", { className: "swarm-zzz", "aria-hidden": "true" }, "z") : null,
        h(Clamp, { text: workerTaskTitle(model, worker), lines: 1, className: "swarm-muted swarm-member-task" }),
        h("span", { className: "swarm-mono" }, worker.model),
      ),
      h("span", { className: "swarm-member-now" }, h(Clamp, { text: action === null ? "Idle" : `Now: ${action}`, lines: 1, className: "swarm-muted" })),
    ),
  );
}
