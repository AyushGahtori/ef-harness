import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { CanvasAutoOpen } from "./canvas-auto-open.js";
import { type Milestone, ProgressFeed, type SyntheticPoster } from "./progress.js";
import { PlanningFollower } from "./planning-follow.js";
import { failureKeyOf, offerNativeRetryUnlessShown } from "./retry-dedupe.js";
import type { EfTurns, TurnOutcome } from "./turn.js";

/**
 * The live surfaces of one folder's window, wired to one harnessd client (B5.2): the milestone feed (plan form, retry
 * card or form), the planning follow (a run no chat turn waits on), and the Canvas on architecture. Moved out of index.ts
 * unchanged, so the end-to-end test drives the same wiring the plugin runs.
 */
export interface LiveSurfaceDeps {
  readonly client: HarnessdClient;
  readonly turns: EfTurns;
  readonly sessions: () => readonly string[];
  readonly projectId: () => string | null;
  readonly accepts: (event: HarnessdEvent) => boolean;
  /** Posts a synthetic message into a session (the feed's milestone lines). */
  readonly post: SyntheticPoster;
  /** Starts a scripted turn on a session with the follow outcome. */
  readonly speak: (sessionID: string, outcome: TurnOutcome) => Promise<void>;
  readonly costUsd: () => number | null;
  readonly log: PluginLog;
  readonly openPanel: (panel: "canvas") => void;
  /** Tells the window a milestone happened (the GUI's event). */
  readonly emitMilestone: (milestone: Milestone, event: HarnessdEvent) => void;
  readonly offerPlanForm: (sessionID: string) => Promise<unknown>;
  readonly offerRetryForm: (sessionID: string, seq: number, text: string) => Promise<unknown>;
}

export interface LiveSurfaces {
  stop(): void;
}

export function wireLiveSurfaces(deps: LiveSurfaceDeps): LiveSurfaces {
  const { client, turns, log } = deps;

  const feed = new ProgressFeed(
    client,
    deps.sessions,
    deps.post,
    log,
    (milestone, event) => {
      const session = deps.sessions().at(-1);
      if (!session) return;
      if (milestone.type === "pipeline.plan_preview") {
        void deps.offerPlanForm(session).catch((error: unknown) => log("form.plan_offer_failed", { error: String(error) }));
      } else if (milestone.type === "pipeline.failed") {
        // One visible retry per failure: a card shown in an open turn for this failure replaces the native form (B4.3).
        offerNativeRetryUnlessShown(turns, failureKeyOf(event), () => {
          void deps.offerRetryForm(session, event.seq, milestone.text).catch((error: unknown) => log("form.retry_offer_failed", { error: String(error) }));
        });
      }
      deps.emitMilestone(milestone, event);
    },
    deps.accepts,
  );
  feed.start();

  // A planning run that no chat turn is waiting on (the approval, a retry from outside, a restart) gets its own live Updates turn.
  const follower = new PlanningFollower({
    client,
    sessions: deps.sessions,
    busy: () => turns.busy,
    speak: (sessionID, outcome) => deps.speak(sessionID, outcome),
    accepts: deps.accepts,
    retryOffer: (failure, failureKey) => turns.retryOffer(failure, failureKey),
    costUsd: deps.costUsd,
    log,
  });
  follower.start();

  // Architecture ready opens the Canvas once per run (BUG-020). Events replayed after a reconnect are history, not news:
  // the client flags the subscribe batch that replays them (`catchingUp`).
  const canvasAutoOpen = new CanvasAutoOpen({ open: (panel) => deps.openPanel(panel), accepts: deps.accepts });
  const onCanvasEvent = (event: HarnessdEvent): void => {
    canvasAutoOpen.onEvent(event, !client.catchingUp);
  };
  client.on("event", onCanvasEvent);

  return {
    stop(): void {
      feed.stop();
      follower.stop();
      client.off("event", onCanvasEvent);
    },
  };
}
