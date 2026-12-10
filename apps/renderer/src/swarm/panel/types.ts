import type { SwarmModel } from "../store/model.js";
import type { PanelTab, ReplaySpeed, SwarmUi } from "../store/swarmStore.js";

/** The replay controls. The scrubber, play and speed all go through these. */
export interface ReplayActions {
  start(): void;
  seek(seq: number): void;
  play(): void;
  pause(): void;
  setSpeed(speed: ReplaySpeed): void;
  goLive(): void;
}

/** What the panel may change. Everything else flows down read-only from the store. */
export interface PanelActions {
  select(workerId: string | null): void;
  setTab(tab: PanelTab): void;
  /**
   * The replay controls. Optional: a host without them shows the scrubber disabled, so the panel never claims a
   * control works when nothing is wired to it.
   */
  readonly replay?: ReplayActions;
}

export interface PanelProps {
  readonly model: SwarmModel;
  readonly ui: SwarmUi;
  readonly actions: PanelActions;
}

/** A stable DOM id from an arbitrary worker or thread id. */
export function domId(prefix: string, id: string): string {
  return `${prefix}-${id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}
