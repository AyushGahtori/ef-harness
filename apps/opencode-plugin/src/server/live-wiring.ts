import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { CanvasAutoOpen } from "./canvas-auto-open.js";
import { type Milestone, ProgressFeed, type SyntheticPoster } from "./progress.js";
import { BuildEndAnnouncer, type TakenEnd } from "./build-end.js";
import { PlanningFollower } from "./planning-follow.js";
import { featuresFromResumeStatus } from "./catch-up.js";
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
  /** A build ended without the app's packages: the card that offers to install them and try the app. */
  /** The finished report of a build that left something to put in the folder, else undefined. */
  readonly buildReport?: (payload: unknown, failures: Record<string, string>) => Promise<string | undefined>;
  readonly offerTryForm?: (sessionID: string, seq: number) => Promise<unknown>;
}

export interface LiveSurfaces {
  stop(): void;
  /** A chat of this project shows up (opened, sent to): it joins the project's live planning view (B10). */
  /** A chat of this folder was opened: it gets the end of a build nobody has said yet. */
  readonly opened: (sessionID: string) => Promise<void>;
  attach(sessionID: string): void;
  /** True while a live planning follow run is open. */
  busy(): boolean;
  /** Epoch ms when the planning follower most recently handed off a reopened discovery question card. */
  questionOfferedAt(): number;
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
      } else if (milestone.type === "build.completed" && (event.payload as { needsInstall?: unknown }).needsInstall === true && !client.catchingUp) {
        void deps.offerTryForm?.(session, event.seq).catch((error: unknown) => log("form.try_offer_failed", { error: String(error) }));
      }
      deps.emitMilestone(milestone, event);
    },
    deps.accepts,
  );
  feed.start();

  // The end of every build, said once: by the live turn above, else here.
  const announcer = new BuildEndAnnouncer({
    take: async () => ((await client.call("build.takeEnd", {}, { timeoutMs: 15_000 })) as { end?: TakenEnd | null }).end ?? null,
    report: async (payload, failures) => deps.buildReport?.(payload, failures),
    say: (sessionID, text, shown) => deps.speak(sessionID, { text, posted: shown }),
    hold: (id) => client.call("build.holdEnd", { id }, { timeoutMs: 15_000 }),
    posted: (id) => client.call("build.endPosted", { id }, { timeoutMs: 15_000 }),
    sessions: deps.sessions,
    busy: () => turns.busy,
    schedule: (run, delayMs) => void setTimeout(run, delayMs).unref?.(),
    log,
  });
  const onBuildEnd = (event: HarnessdEvent): void => {
    if (deps.accepts(event)) announcer.onEvent(event, client.catchingUp);
  };
  client.on("event", onBuildEnd);

  // A planning run that no chat turn is waiting on (the approval, a retry from outside, a restart) gets its own live Updates turn.
  const follower = new PlanningFollower({
    client,
    sessions: deps.sessions,
    busy: () => turns.busy,
    speak: (sessionID, outcome) => deps.speak(sessionID, outcome),
    accepts: deps.accepts,
    projectId: deps.projectId,
    retryOffer: (failure, failureKey) => turns.retryOffer(failure, failureKey),
    repairStopOffer: (failure, failureKey, acceptEnabled) => turns.repairStopOffer(failure, failureKey, acceptEnabled),
    recoveryOffer: (failure, failureKey) => turns.recoveryOffer(failure, failureKey),
    questionOffer: (text, card) => turns.questionOffer(text, card),
    // The catch-up reads the daemon's feature counts (read only); a failed read leaves the line without them.
    features: () => client.call("resume.status", {}, { timeoutMs: 3_000 }).then(featuresFromResumeStatus, () => null),
    costUsd: deps.costUsd,
    buildWords: () => announcer.words(),
    log,
  });
  follower.start();
  // A chat sent to attaches to the live run; the attaches a busy chat turn deferred happen when the turns go idle (B10).
  turns.onSend = (sessionID) => follower.attach(sessionID);
  turns.onIdle = () => follower.flushPending();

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
      client.off("event", onBuildEnd);
      client.off("event", onCanvasEvent);
    },
    attach: (sessionID) => follower.attach(sessionID),
    opened: (sessionID) => announcer.opened(sessionID),
    busy: () => follower.active,
    questionOfferedAt: () => follower.questionOfferedAt,
  };
}
