import { createElement as h, type ReactNode } from "react";

export interface ClampProps {
  readonly text: string;
  /** 1 for a single line, 2 or 4 for a clamped block (spec §1 "Calm truncation"). */
  readonly lines?: 1 | 2 | 4;
  readonly tag?: "span" | "p" | "div" | "h3" | "h4";
  readonly className?: string;
  readonly children?: ReactNode;
}

/**
 * Clamps long text visually but keeps every character in the DOM. The full text is in `title`, so a hover shows
 * it and a screen reader reads all of it.
 */
export function Clamp(props: ClampProps) {
  const lines = props.lines ?? 1;
  const base = lines === 1 ? "swarm-clamp-1" : lines === 2 ? "swarm-clamp-2" : "swarm-clamp-4";
  return h(
    props.tag ?? "span",
    { className: props.className === undefined ? base : `${base} ${props.className}`, title: props.text },
    props.text,
    props.children,
  );
}
