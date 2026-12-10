import { createElement as h } from "react";
import { hueFor, OCTOPUS_CROWN, OCTOPUS_EYE, octopusSprite, type OctopusVariant } from "./pixelOctopus.js";

export type AvatarSize = 16 | 28 | 48;

/** Pixel radius of the tile: 12px for the 28px and 48px sizes (spec §5), a small radius on the 16px chip. */
function tileRadius(size: AvatarSize): number {
  return size === 16 ? 4 : 12;
}

export interface AvatarProps {
  /** Seeds the tentacle pattern, so the same worker always draws the same octopus. */
  readonly seed: string;
  readonly hueSlot: number;
  readonly size: AvatarSize;
  readonly variant?: OctopusVariant;
  /** Idle and sleeping workers are dimmed to 70% (spec §4.3). */
  readonly dimmed?: boolean;
}

/**
 * A procedurally drawn pixel octopus on a tile tinted with its hue. Decorative: the name next to it carries the
 * meaning, so the image is hidden from assistive technology.
 */
export function Avatar(props: AvatarProps) {
  const hue = hueFor(props.hueSlot);
  const sprite = octopusSprite(props.seed, props.variant ?? "octopus");
  const inset = props.size === 16 ? 2 : 4;
  const radius = tileRadius(props.size);
  const rects = sprite.cells.map((cell, index) =>
    h("rect", {
      key: index,
      x: cell.x,
      y: cell.y,
      width: 1,
      height: 1,
      fill: cell.kind === "eye" ? OCTOPUS_EYE : cell.kind === "crown" ? OCTOPUS_CROWN : hue,
    }),
  );
  return h(
    "span",
    {
      className: "swarm-avatar",
      "aria-hidden": "true",
      "data-size": String(props.size),
      "data-hue": String(props.hueSlot),
      style: {
        width: `${String(props.size)}px`,
        height: `${String(props.size)}px`,
        borderRadius: `${String(radius)}px`,
        background: `${hue}2e`,
        border: `1px solid ${hue}66`,
        opacity: props.dimmed === true ? 0.7 : 1,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flex: "none",
        boxSizing: "border-box",
      },
    },
    h(
      "svg",
      {
        viewBox: `0 0 ${String(sprite.width)} ${String(sprite.height)}`,
        width: props.size - inset * 2,
        height: props.size - inset * 2,
        shapeRendering: "crispEdges",
        focusable: "false",
      },
      ...rects,
    ),
  );
}
