import { createElement as h } from "react";
import type { StatusTone } from "../../store/selectors.js";
import { TONE_COLOR } from "./StatusDot.js";

export interface MiniProgressProps {
  readonly done: number;
  readonly total: number;
  readonly tone: StatusTone;
  readonly label: string;
}

/** A thin bar for "n/m". The numbers are printed next to it, so the bar is not the only signal. */
export function MiniProgress(props: MiniProgressProps) {
  const total = Math.max(0, props.total);
  const done = Math.min(Math.max(0, props.done), total);
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  return h(
    "span",
    { className: "swarm-mini", role: "progressbar", "aria-label": props.label, "aria-valuemin": 0, "aria-valuemax": total, "aria-valuenow": done },
    h("span", { className: "swarm-mini-fill", style: { width: `${String(percent)}%`, background: TONE_COLOR[props.tone] } }),
  );
}
