import { createElement as h, type CSSProperties } from "react";
import { REPLAY_SPEEDS, type SwarmUi } from "../../store/swarmStore.js";
import { formatClock } from "../format.js";
import type { PanelActions } from "../types.js";

/**
 * The words above the scrubber. Live when the view follows the run. Otherwise the replay position, and how many live
 * events are held back until "Go live".
 */
export function timelineStatus(ui: SwarmUi): string {
  if (ui.liveSeq === 0) return "No events yet. Replay starts once the run has events.";
  if (ui.replay === null) return `Live, event ${String(ui.liveSeq)}`;
  const at = ui.replay.clock > 0 ? formatClock(ui.replay.clock) : "the start";
  const held = ui.replay.buffered > 0 ? `, ${String(ui.replay.buffered)} new held until Go live` : "";
  return `Replay at event ${String(ui.replay.seq)} of ${String(ui.liveSeq)}, ${at}${held}`;
}

/** The note while an older window loads for a seek. Empty when nothing is loading. */
export function timelineLoading(ui: SwarmUi): string {
  return ui.replay !== null && ui.replay.loadSeq !== null ? "Loading older events…" : "";
}

export interface TimelineProps {
  readonly ui: SwarmUi;
  readonly actions: PanelActions;
}

/**
 * The replay scrubber, shared by the stage and every tab. Dragging or the arrow keys seek. Play and pause move through
 * the run at 1x, 4x or 16x, and "Go live" returns to the newest state. With no replay actions wired, every control is
 * disabled and the panel says so by the controls' state, not by a claim.
 */
export function Timeline(props: TimelineProps) {
  const { ui, actions } = props;
  const replay = actions.replay;
  const enabled = replay !== undefined && ui.liveSeq > 0;
  const playing = ui.replay?.playing === true;
  const position = ui.replay?.seq ?? ui.liveSeq;
  const replaying = ui.replay !== null;
  const fillPct = ui.liveSeq > 0 ? Math.max(0, Math.min(100, (position / ui.liveSeq) * 100)) : 0;

  return h(
    "section",
    { "aria-label": "Replay", className: "swarm-replay" },
    h("p", { className: "swarm-replay-status" }, timelineStatus(ui)),
    // Always present, so the polite region is announced when a load starts and ends.
    h("p", { role: "status", "aria-live": "polite", className: "swarm-replay-status" }, timelineLoading(ui)),
    h(
      "div",
      { className: "swarm-replay-row" },
      h(
        "button",
        {
          type: "button",
          disabled: !enabled,
          "aria-label": playing ? "Pause replay" : "Play replay",
          className: "swarm-btn swarm-btn-play",
          onClick: () => {
            if (playing) replay?.pause();
            else replay?.play();
          },
        },
        playing ? "Pause" : "Play",
      ),
      h("input", {
        type: "range",
        min: 0,
        max: ui.liveSeq,
        step: 1,
        value: position,
        disabled: !enabled,
        "aria-label": "Replay position",
        "aria-valuetext": `Event ${String(position)} of ${String(ui.liveSeq)}`,
        className: "swarm-scrubber",
        style: { ["--range-pct" as string]: `${fillPct.toFixed(2)}%` } as CSSProperties,
        onChange: (event: { readonly currentTarget: { readonly value: string } }) => {
          replay?.seek(Number(event.currentTarget.value));
        },
      }),
      h(
        "div",
        { role: "group", "aria-label": "Playback speed", className: "swarm-speeds" },
        ...REPLAY_SPEEDS.map((speed) =>
          h(
            "button",
            {
              key: speed,
              type: "button",
              disabled: !enabled,
              "aria-pressed": ui.replaySpeed === speed ? "true" : "false",
              className: "swarm-btn swarm-speed",
              onClick: () => {
                replay?.setSpeed(speed);
              },
            },
            `${String(speed)}×`,
          ),
        ),
      ),
      h(
        "button",
        {
          type: "button",
          disabled: !replaying || replay === undefined,
          className: "swarm-btn swarm-btn-live",
          onClick: () => {
            replay?.goLive();
          },
        },
        ui.replay !== null && ui.replay.buffered > 0 ? `Go live (${String(ui.replay.buffered)})` : "Go live",
      ),
    ),
  );
}
