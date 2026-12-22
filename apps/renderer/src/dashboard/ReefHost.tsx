import { useCallback } from "react";
import { SWARM_SLOT } from "../swarm/swarmSlot.js";

/**
 * The place for the live Reef. The swarm runtime (started once with the page) fills the slot with its own view and
 * keeps it across tab switches, so the selected worker, zoom and replay position stay.
 */
export function ReefHost() {
  const host = useCallback((node: HTMLDivElement | null) => {
    if (!node || node.childElementCount > 0) return;
    const slot = node.ownerDocument.createElement("div");
    slot.dataset.preserveSlot = SWARM_SLOT;
    slot.setAttribute("role", "status");
    slot.textContent = "The Reef is loading.";
    node.appendChild(slot);
  }, []);
  return <div className="ef-dash-panel ef-reef-host" data-panel="swarm" ref={host} />;
}
