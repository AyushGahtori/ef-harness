import { createElement as h } from "react";
import type { Announcement } from "./store/swarmStore.js";

/**
 * The aria-live region for important changes: "Phase X complete", "Worker Y failed". It is visually hidden. It
 * announces live events only, so reopening a run does not replay its history aloud.
 */
export function LiveRegion(props: { readonly announcement: Announcement | null }) {
  return h(
    "div",
    {
      className: "swarm-sr",
      role: "status",
      "aria-live": "polite",
      "aria-atomic": "true",
      "data-announcement": props.announcement === null ? "0" : String(props.announcement.id),
    },
    props.announcement?.text ?? "",
  );
}
