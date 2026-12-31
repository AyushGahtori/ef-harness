import { createElement as h, useState } from "react";
import { partyLabel } from "../../store/words.js";
import { SWARM_PHASES } from "@ef-harness/shared-contracts/swarm-events.js";
import type { BoardEntry, SwarmModel, WorkerRecord } from "../../store/model.js";
import {
  ALL_BOARD_FILTER,
  boardFeed,
  boardHandles,
  COORDINATOR_HANDLE,
  liveWorkers,
  PHASE_LABEL,
  type BoardFilter,
} from "../../store/selectors.js";
import { Avatar } from "../common/Avatar.js";
import { Clamp } from "../common/Clamp.js";
import { formatClock } from "../format.js";
import { renderBoardMarkdown } from "../markdown.js";
import { domId, type PanelProps } from "../types.js";

const KIND_OPTIONS = ["brief", "report", "question", "error", "answer"] as const;

const KIND_LABEL: Readonly<Record<(typeof KIND_OPTIONS)[number], string>> = {
  brief: "Brief",
  report: "Report",
  question: "Question",
  error: "Error",
  answer: "Answer",
};

/** Board: a chronological feed of every agent message, with search and filters (spec §4.2). */
export function BoardTab(props: PanelProps) {
  const { model } = props;
  const [filter, setFilter] = useState<BoardFilter>(ALL_BOARD_FILTER);
  const entries = boardFeed(model, filter);
  const handles = boardHandles(model);
  const update = (patch: Partial<BoardFilter>): void => {
    setFilter({ ...filter, ...patch });
  };
  return h(
    "div",
    { className: "swarm-stack", "data-tab-content": "board" },
    h(
      "div",
      { className: "swarm-filters", role: "search" },
      h("label", { className: "swarm-sr", htmlFor: "swarm-board-search" }, "Search board"),
      h("input", {
        id: "swarm-board-search",
        type: "search",
        className: "swarm-input",
        placeholder: "Search posts",
        value: filter.search,
        onChange: (event: { currentTarget: { value: string } }) => {
          update({ search: event.currentTarget.value });
        },
      }),
      h(FilterSelect, {
        id: "swarm-board-member",
        label: "Member",
        value: filter.member,
        options: [{ value: "all", label: "All members" }, ...handles.map((handle) => ({ value: handle, label: partyLabel(model, handle) }))],
        onChange: (value) => {
          update({ member: value });
        },
      }),
      h(FilterSelect, {
        id: "swarm-board-kind",
        label: "Type",
        value: filter.kind,
        options: [{ value: "all", label: "All types" }, ...KIND_OPTIONS.map((kind) => ({ value: kind, label: KIND_LABEL[kind] }))],
        onChange: (value) => {
          update({ kind: value as BoardFilter["kind"] });
        },
      }),
      h(FilterSelect, {
        id: "swarm-board-phase",
        label: "Phase",
        value: filter.phase,
        options: [{ value: "all", label: "All phases" }, ...SWARM_PHASES.map((phase) => ({ value: phase, label: PHASE_LABEL[phase] }))],
        onChange: (value) => {
          update({ phase: value as BoardFilter["phase"] });
        },
      }),
    ),
    h("p", { className: "swarm-muted" }, `${String(entries.length)} of ${String(model.board.length)} posts`),
    entries.length === 0
      ? h("p", { className: "swarm-muted" }, model.board.length === 0 ? "No messages yet. The coordinator's briefs and the workers' reports appear here." : "No posts match these filters.")
      : h("ol", { className: "swarm-feed", "aria-label": "Board posts" }, ...entries.map((entry) => h(BoardPost, { key: `${String(entry.envelopeSeq)}:${String(entry.seq)}`, entry, model }))),
  );
}

function FilterSelect(props: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly options: readonly { value: string; label: string }[];
  readonly onChange: (value: string) => void;
}) {
  return h(
    "span",
    { className: "swarm-select" },
    h("label", { className: "swarm-sr", htmlFor: props.id }, props.label),
    h(
      "select",
      {
        id: props.id,
        className: "swarm-input",
        value: props.value,
        onChange: (event: { currentTarget: { value: string } }) => {
          props.onChange(event.currentTarget.value);
        },
      },
      ...props.options.map((option) => h("option", { key: option.value, value: option.value }, option.label)),
    ),
  );
}

function senderOf(model: SwarmModel, handle: string): { worker: WorkerRecord | null; coordinator: boolean } {
  if (handle === COORDINATOR_HANDLE) return { worker: null, coordinator: true };
  const worker = liveWorkers(model).find((candidate) => candidate.handle === handle || candidate.id === handle) ?? null;
  return { worker, coordinator: false };
}

/** One post: avatar, `@from → @to`, `#n · time`, a four-line clamp with a fade, and an expander to markdown. */
function BoardPost(props: { readonly entry: BoardEntry; readonly model: SwarmModel }) {
  const [open, setOpen] = useState(false);
  const { entry, model } = props;
  const sender = senderOf(model, entry.from);
  const bodyId = domId("swarm-post-body", `${String(entry.envelopeSeq)}-${String(entry.seq)}`);
  const to = entry.to.length === 0 ? "everyone" : entry.to.map((handle) => partyLabel(model, handle)).join(", ");
  return h(
    "li",
    { className: "swarm-post", "data-kind": entry.kind },
    h(
      "div",
      { className: "swarm-post-head" },
      sender.coordinator
        ? h(Avatar, { seed: "coordinator", hueSlot: 0, size: 28, variant: "head" })
        : h(Avatar, { seed: sender.worker?.id ?? entry.from, hueSlot: sender.worker?.hueSlot ?? 0, size: 28 }),
      h(
        "div",
        { className: "swarm-post-route" },
        h(Clamp, { text: `${partyLabel(model, entry.from)} → ${to}`, lines: 1, tag: "p", className: "swarm-handle" }),
        h("span", { className: "swarm-kind" }, KIND_LABEL[entry.kind]),
      ),
      h("span", { className: "swarm-muted swarm-post-meta", title: new Date(entry.at).toISOString() }, `#${String(entry.seq)} · ${formatClock(entry.at)}`),
    ),
    open
      ? h("div", {
          id: bodyId,
          className: "swarm-post-body swarm-markdown",
          dangerouslySetInnerHTML: { __html: renderBoardMarkdown(entry.body) },
        })
      : h(
          "div",
          { id: bodyId, className: "swarm-post-body swarm-post-clamp" },
          h(Clamp, { text: entry.body, lines: 4, tag: "p" }),
        ),
    h(
      "button",
      {
        type: "button",
        className: "swarm-link",
        "aria-expanded": open ? "true" : "false",
        "aria-controls": bodyId,
        onClick: () => {
          setOpen(!open);
        },
      },
      open ? "Show less" : "Show more",
    ),
  );
}
