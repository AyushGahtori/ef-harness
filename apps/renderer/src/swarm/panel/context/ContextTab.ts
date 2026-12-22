import { createElement as h, type CSSProperties, type ReactNode } from "react";
import type { ContextItemSummary, ContextKind } from "@ef-harness/shared-contracts";
import type { SwarmModel } from "../../store/model.js";
import { budgetPercent, budgetView, workerById, type BudgetView } from "../../store/selectors.js";
import { formatAgo } from "../format.js";
import { WorkerChip } from "../common/WorkerChip.js";

const BLUE = "var(--blue, #3b82f6)";
const AMBER = "var(--amber, #e0b44c)";
const RED = "var(--red, #ef5b5b)";
const TEXT_1 = "var(--text-1, #ececef)";
const TEXT_2 = "var(--text-2, #9a9aa2)";
const BORDER = "var(--border, #26262a)";

/** The bottle's breakdown, in the spec's order (§4.5). */
export const KIND_LABEL: Readonly<Record<ContextKind, string>> = {
  discovery: "Discovery answers",
  spec: "Spec",
  architecture: "Architecture",
  decision: "Decisions",
  code: "Code index",
  file: "Files",
};

const KIND_ORDER: readonly ContextKind[] = ["discovery", "spec", "architecture", "decision", "code", "file"];

export interface KindTotal {
  readonly kind: ContextKind;
  readonly label: string;
  readonly tokens: number;
  /** 0..1 of all the bottle's tokens. 0 when the bottle is empty. */
  readonly share: number;
}

/** Tokens per kind, in the spec's order. Every kind appears, so the breakdown never changes shape. */
export function kindTotals(items: readonly ContextItemSummary[]): KindTotal[] {
  const tokens = new Map<ContextKind, number>(KIND_ORDER.map((kind) => [kind, 0] as const));
  for (const item of items) tokens.set(item.kind, (tokens.get(item.kind) ?? 0) + item.tokens);
  const total = KIND_ORDER.reduce((sum, kind) => sum + (tokens.get(kind) ?? 0), 0);
  return KIND_ORDER.map((kind) => {
    const value = tokens.get(kind) ?? 0;
    return { kind, label: KIND_LABEL[kind], tokens: value, share: total === 0 ? 0 : value / total };
  });
}

/** The words for a budget's warning state. Text, so the state is never shown by colour alone. */
export function budgetWords(view: BudgetView): string {
  if (view.limitUsd === null || view.ratio === null) return "No limit set";
  const percent = budgetPercent(view.ratio);
  if (view.level === "red") return `Budget reached: ${String(percent)}% or more used`;
  if (view.level === "amber") return `Warning: ${String(percent)}% of budget used`;
  return `Within budget: ${String(percent)}% used`;
}

/** The SVG polyline points for a sparkline. Pure, so the same samples always draw the same line. */
export function sparklinePoints(values: readonly number[], width: number, height: number): string {
  if (values.length === 0) return "";
  const high = Math.max(...values);
  const low = Math.min(...values);
  const span = high - low || 1;
  const step = values.length === 1 ? 0 : width / (values.length - 1);
  return values
    .map((value, index) => `${(index * step).toFixed(1)},${(height - ((value - low) / span) * height).toFixed(1)}`)
    .join(" ");
}

export interface ContextTabProps {
  readonly model: SwarmModel;
  /** The wall clock, for "2m ago" labels. */
  readonly now: number;
}

/** The Context tab (spec §4.5): the bottle, the topics the workers asked for, and the budget. */
export function ContextTab(props: ContextTabProps) {
  const { model, now } = props;
  return h(
    "div",
    { className: "swarm-context", style: { display: "flex", flexDirection: "column", gap: "16px", fontSize: "13px" } },
    bottleSection(model, now),
    topicsSection(model),
    handoffsSection(model, now),
    budgetSection(model),
  );
}

function section(title: string, ...children: ReactNode[]): ReactNode {
  return h(
    "section",
    { "aria-label": title, style: { display: "flex", flexDirection: "column", gap: "8px" } },
    h("h3", { style: headingStyle() }, title),
    ...children,
  );
}

function bottleSection(model: SwarmModel, now: number): ReactNode {
  const items = model.context?.items ?? [];
  const fill = Math.round((model.context?.fill ?? 0) * 100);
  const totals = kindTotals(items);
  const total = totals.reduce((sum, row) => sum + row.tokens, 0);
  const newest = [...items].sort((a, b) => b.updatedAt - a.updatedAt);
  return section(
    "Bottle",
    h(Meter, { label: "Bottle fill", percent: fill, text: `${String(fill)}% full` }),
    total === 0
      ? h("p", { style: mutedStyle() }, "Nothing in the bottle yet. Inko is curious.")
      : h(
          "ul",
          { "aria-label": "Breakdown by kind", style: listStyle() },
          ...totals.map((row) =>
            h("li", { key: row.kind }, `${row.label}: ${String(row.tokens)} tokens (${String(Math.round(row.share * 100))}%)`),
          ),
        ),
    newest.length === 0
      ? null
      : h(
          "ul",
          { "aria-label": "Knowledge items", style: listStyle() },
          ...newest.map((item) =>
            h(
              "li",
              { key: item.id },
              `${item.title}, ${KIND_LABEL[item.kind]}, ${String(item.tokens)} tokens, updated ${formatAgo(now, item.updatedAt)}`,
            ),
          ),
        ),
  );
}

function topicsSection(model: SwarmModel): ReactNode {
  const requests = [...model.contextRequests].reverse();
  return section(
    "Topics",
    requests.length === 0
      ? h("p", { style: mutedStyle() }, "No context requests yet.")
      : h(
          "ul",
          { "aria-label": "Context requests", style: { ...listStyle(), listStyle: "none", paddingLeft: 0 } },
          ...requests.map((request) => {
            const requester = workerById(model, request.requester);
            const handle = requester?.handle ?? request.requester;
            const open = request.status === "open";
            return h(
              "li",
              { key: request.requestId, style: { display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" } },
              h("span", null, open ? `Need: ${request.topic}` : request.topic),
              h(WorkerChip, { handle, seed: requester?.id ?? handle, hueSlot: requester?.hueSlot ?? 0 }),
              h("span", { style: mutedStyle() }, open ? "Open" : "Delivered"),
            );
          }),
        ),
  );
}

function handoffsSection(model: SwarmModel, now: number): ReactNode {
  const recent = [...model.handoffs].reverse().slice(0, 8);
  return section(
    "Recent hand-offs",
    recent.length === 0
      ? h("p", { style: mutedStyle() }, "No hand-offs yet.")
      : h(
          "ul",
          { "aria-label": "Recent hand-offs", style: listStyle() },
          ...recent.map((handoff) => {
            const handle = workerById(model, handoff.workerId)?.handle ?? handoff.workerId;
            return h(
              "li",
              { key: `${String(handoff.seq)}` },
              `@${handle} took ${KIND_LABEL[handoff.kind]}, ${formatAgo(now, handoff.at)}`,
            );
          }),
        ),
  );
}

function budgetSection(model: SwarmModel): ReactNode {
  const budget = model.budget;
  if (budget === null) return section("Budget", h("p", { style: mutedStyle() }, "No usage reported yet."));
  const view = budgetView(model);
  const words = budgetWords(view);
  const cap = view.limitUsd === null ? "no limit set" : `cap $${view.limitUsd.toFixed(2)}`;
  const color = view.level === "red" ? RED : view.level === "amber" ? AMBER : TEXT_2;
  const samples = model.budgetHistory;
  const first = samples[0];
  const latest = samples[samples.length - 1];
  return section(
    "Budget",
    h("p", { style: { color: TEXT_1, margin: 0 } }, `Spent $${budget.usedUsd.toFixed(2)} (${cap}). ${String(budget.tokens)} tokens.`),
    h("p", { style: { color, fontWeight: 600, margin: 0 } }, words),
    view.ratio === null
      ? null
      : h(Meter, { label: "Budget used", percent: Math.min(100, budgetPercent(view.ratio)), text: words, color }),
    samples.length === 0
      ? null
      : h(
          "div",
          { style: { display: "flex", flexDirection: "column", gap: "4px" } },
          h(
            "svg",
            {
              viewBox: "0 0 240 40",
              width: "100%",
              height: 40,
              "aria-hidden": "true",
              focusable: "false",
              preserveAspectRatio: "none",
            },
            h("polyline", {
              points: sparklinePoints(
                samples.map((sample) => sample.tokens),
                240,
                40,
              ),
              fill: "none",
              stroke: BLUE,
              strokeWidth: 2,
            }),
          ),
          h(
            "p",
            { style: mutedStyle() },
            first === undefined || latest === undefined
              ? ""
              : `${String(samples.length)} budget updates. Tokens went from ${String(first.tokens)} to ${String(latest.tokens)}.`,
          ),
        ),
  );
}

interface MeterProps {
  readonly label: string;
  readonly percent: number;
  readonly text: string;
  readonly color?: string;
}

function Meter(props: MeterProps) {
  const percent = Math.max(0, Math.min(100, props.percent));
  return h(
    "div",
    {
      role: "progressbar",
      "aria-label": props.label,
      "aria-valuemin": 0,
      "aria-valuemax": 100,
      "aria-valuenow": percent,
      "aria-valuetext": props.text,
      style: { height: "8px", borderRadius: "999px", background: BORDER, overflow: "hidden" },
    },
    h("div", { style: { width: `${String(percent)}%`, height: "100%", background: props.color ?? BLUE } }),
  );
}

function headingStyle(): CSSProperties {
  return { fontSize: "14px", fontWeight: 600, margin: 0, color: TEXT_1 };
}

function mutedStyle(): CSSProperties {
  return { color: TEXT_2, fontSize: "13px", margin: 0 };
}

function listStyle(): CSSProperties {
  return { color: TEXT_2, fontSize: "13px", margin: 0, paddingLeft: "18px", display: "flex", flexDirection: "column", gap: "4px" };
}
