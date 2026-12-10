import { createElement as h } from "react";
import { Avatar } from "./Avatar.js";

export interface WorkerChipProps {
  readonly handle: string;
  /** Known workers carry their hue and id. An unknown sender (a handle with no worker record) gets a neutral tile. */
  readonly seed?: string;
  readonly hueSlot?: number;
}

/** "@handle" chip with a 16px avatar, on the hover surface with a 1px border (spec §5). */
export function WorkerChip(props: WorkerChipProps) {
  return h(
    "span",
    { className: "swarm-chip", title: `@${props.handle}` },
    h(Avatar, { seed: props.seed ?? props.handle, hueSlot: props.hueSlot ?? 0, size: 16 }),
    h("span", { className: "swarm-chip-handle" }, `@${props.handle}`),
  );
}
