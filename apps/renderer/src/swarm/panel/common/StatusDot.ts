import { createElement as h } from "react";
import type { StatusTone } from "../../store/selectors.js";

/** Tone to colour. Colour is always paired with a visible word (spec §1 "Status at a glance"). */
export const TONE_COLOR: Readonly<Record<StatusTone, string>> = {
  blue: "#3b82f6",
  green: "#7cc36b",
  amber: "#e0b44c",
  red: "#ef5b5b",
  grey: "#6b6b73",
};

export interface StatusDotProps {
  readonly tone: StatusTone;
  readonly word: string;
  readonly pulse?: boolean;
}

/** Dot plus word. The dot is decorative; the word is what assistive technology and colour-blind users read. */
export function StatusDot(props: StatusDotProps) {
  return h(
    "span",
    { className: "swarm-status", "data-tone": props.tone },
    h("span", {
      className: props.pulse === true ? "swarm-dot swarm-dot-pulse" : "swarm-dot",
      "aria-hidden": "true",
      style: { background: TONE_COLOR[props.tone] },
    }),
    h("span", { className: "swarm-status-word" }, props.word),
  );
}
