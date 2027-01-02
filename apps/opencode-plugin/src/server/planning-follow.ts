import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { catchUpLine } from "./catch-up.js";
import { formatElapsed, LiveProgress } from "./live-progress.js";
import { failureKeyOf } from "./retry-dedupe.js";
import type { QuestionCard } from "./question-bridge.js";
import type { TurnOutcome } from "./turn.js";

/**
 * The live view of a planning run, for every chat of the project (B10). A run is tracked as soon as a live stage event
 * arrives, whoever started it: a restart's recovery, another chat, the command line. Each chat of this project attaches to
 * the run: it gets one catch-up line (features done, the task being written, the cost), then the lines from then on, as
 * one live "Updates" turn. A chat attaches once per run, so a line is never printed twice. A run ends on `plan_preview`,
 * `pipeline.failed`, a failed or stopped stage, or a planning complete; a run that goes quiet for `idleCloseMs` ends too.
 * A chat turn in flight shows its own run's lines, so attaches made while one runs wait for it to finish.
 */
export interface FollowDeps {
  readonly client: Pick<HarnessdClient, "on" | "off">;
  /** Every chat of this folder's project. Each one attaches to a live run. */
  readonly sessions: () => readonly string[];
  readonly busy: () => boolean;
  /** Starts a scripted turn on this session with the follow outcome. */
  readonly speak: (sessionID: string, outcome: TurnOutcome) => Promise<void>;
  readonly accepts: (event: HarnessdEvent) => boolean;
  /** This folder's project. An event that names another project is never shown here (B10). Null when not known yet. */
  readonly projectId?: () => string | null;
  /** Takes the build's closing words; null when they were already said. */
  readonly buildWords?: () => Promise<{ readonly text: string; readonly shown: () => void } | null>;
  /** Offers the retry card a failed run ends with (B3.1). Without it the follow says how to retry in text only. */
  readonly retryOffer?: (failure: string, failureKey: string) => Promise<TurnOutcome>;
  /** The repair-stop card: Retry (`plan.retry`) and Accept with warnings (`plan.acceptWarnings`). */
  readonly repairStopOffer?: (failure: string, failureKey: string, acceptEnabled: boolean) => Promise<TurnOutcome>;
  /** The card of a run resumed after a restart (B10): Continue and Retry from where it stopped. Posted once per key. */
  readonly recoveryOffer?: (failure: string, failureKey: string) => Promise<TurnOutcome>;
  /** Offers a reopened discovery question card when spec/architecture pauses to ask the user. */
  readonly questionOffer?: (text: string, card: QuestionCard) => Promise<TurnOutcome>;
  /** The feature counts for the catch-up line, read from the daemon (read only). Null when the read failed. */
  readonly features?: () => Promise<{ readonly cachedFeatureCount: number; readonly totalFeatureCount: number } | null>;
  readonly costUsd?: () => number | null;
  readonly log: PluginLog;
  readonly now?: () => number;
  readonly idleCloseMs?: number;
}

type Outcome = { text: string; question?: TurnOutcome["question"]; posted?: () => void };

/** One chat's place in a run: its lines queue until the catch-up is written and the turn's writer is ready. */
interface Attachment {
  /** The first chat to attach to a run: it alone gets the failure's retry card. */
  readonly primary: boolean;
  write: ((line: string) => void) | null;
  readonly queue: string[];
  open: boolean;
}

interface ActiveRun {
  readonly progress: LiveProgress;
  readonly startedAt: number;
  /** By session: a chat attaches to a run once. */
  readonly attachments: Map<string, Attachment>;
  /** Chats whose live turn the person interrupted: run events do not open another one until the chat sends again. */
  readonly interrupted: Set<string>;
  /** The lines of the run's first event, while the chats it attaches to are being attached (empty otherwise). */
  startLines: string[];
  readonly end: Promise<Outcome>;
  resolveEnd: (outcome: Outcome) => void;
  ended: boolean;
  failedBy: string;
  timer: ReturnType<typeof setTimeout> | undefined;
}

const rec = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});

/** A stage that starts or is still running: the run this view follows (the discovery stage is the chat's own). */
function startsRun(event: HarnessdEvent): boolean {
  const payload = rec(event.payload);
  return (
    event.type === "pipeline.stage" &&
    typeof payload.stage === "string" &&
    payload.stage !== "discovery" &&
    (payload.status === "started" || payload.status === "running")
  );
}

export class PlanningFollower {
  private run: ActiveRun | null = null;
  /** Chats that asked to attach while a chat turn was in flight: attached when the turns go idle. */
  private readonly pendingAttach = new Set<string>();
  /** The recovery card waiting to be posted, and the keys already posted (one card per key). */
  private cardKey: string | null = null;
  private readonly cardPosted = new Set<string>();
  private lastQuestionEndedAt = 0;
  private readonly listener = (event: HarnessdEvent): void => this.onEvent(event);

  constructor(private readonly deps: FollowDeps) {}

  /** True while a live planning follow run is open. */
  get active(): boolean {
    return this.run !== null && !this.run.ended;
  }

  /** Epoch ms when a follow run most recently closed by handing off a discovery question card. */
  get questionOfferedAt(): number {
    return this.lastQuestionEndedAt;
  }

  start(): void {
    this.deps.client.on("event", this.listener);
  }

  stop(): void {
    this.deps.client.off("event", this.listener);
    const run = this.run;
    this.run = null;
    if (!run || run.ended) return;
    run.ended = true;
    if (run.timer) clearTimeout(run.timer);
    // The chat's live turn would wait for this run for ever, and hold every later message back: it closes here, and the
    // view that starts next opens its own.
    run.resolveEnd({ text: "" });
  }

  /** A chat of this project shows up (opened, sent to): it attaches to the live run, or gets the recovery card. */
  attach(sessionID: string): void {
    this.run?.interrupted.delete(sessionID);
    this.attachWhenIdle(sessionID);
  }

  private attachWhenIdle(sessionID: string): void {
    if (this.deps.busy()) {
      this.pendingAttach.add(sessionID);
      return;
    }
    this.attachNow(sessionID);
  }

  /** The chat turns went idle: the attaches that waited for them happen now. */
  flushPending(): void {
    if (this.deps.busy()) return;
    const waiting = [...this.pendingAttach];
    this.pendingAttach.clear();
    for (const sessionID of waiting) this.attachNow(sessionID);
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private ofThisProject(event: HarnessdEvent): boolean {
    const wanted = this.deps.projectId?.() ?? null;
    const named = rec(event.payload).projectId;
    return wanted === null || typeof named !== "string" || named === wanted;
  }

  private onEvent(event: HarnessdEvent): void {
    if (!this.deps.accepts(event) || !this.ofThisProject(event)) return;
    if (event.type === "recovery.pipeline_resumed") {
      const payload = rec(event.payload);
      this.cardKey = `recovery:${String(payload.projectId ?? "")}:${String(payload.claimId ?? "")}`;
      this.attachAll();
      return;
    }
    let fresh = false;
    if (!this.run) {
      if (!startsRun(event)) return;
      this.run = this.newRun();
      fresh = true;
    }
    const run = this.run;
    this.arm(run);
    const lines = run.progress.ingest(event, this.now());
    if (run.progress.result) {
      this.fanOut(run, lines);
      if (run.progress.result.kind === "failed") run.failedBy = failureKeyOf(event);
      this.finish(run);
      return;
    }
    if (fresh) {
      // The chats attached by the run's own first event get that event's lines, not a catch-up of nothing.
      run.startLines = lines;
      this.attachAll();
      run.startLines = [];
      return;
    }
    this.fanOut(run, lines);
    this.attachAll();
  }

  /** Every chat of the project attaches to the live run (or waits while a chat turn runs). Each chat only once. */
  private attachAll(): void {
    for (const sessionID of this.deps.sessions()) this.attachWhenIdle(sessionID);
  }

  private attachNow(sessionID: string): void {
    this.attachCard(sessionID);
    const run = this.run;
    if (!run || run.attachments.has(sessionID) || run.interrupted.has(sessionID)) return;
    const primary = ![...run.attachments.values()].some((other) => other.primary);
    const attachment: Attachment = { primary, write: null, queue: [], open: false };
    run.attachments.set(sessionID, attachment);
    if (run.startLines.length > 0) {
      attachment.queue.push(...run.startLines);
      attachment.open = true;
    } else {
      this.catchUp(run, attachment);
    }
    // `speak` returns when the turn is admitted, long before it runs: only an interrupt or a failed start releases the chat.
    this.deps
      .speak(sessionID, { text: "", follow: { run: (write, interrupted) => this.bind(run, sessionID, attachment, write, interrupted) } })
      .catch((error: unknown) => {
        this.deps.log("planning_follow.failed", { error: String(error) });
        this.release(run, sessionID, attachment);
      });
  }

  private release(run: ActiveRun, sessionID: string, attachment: Attachment): boolean {
    if (run.ended || run.attachments.get(sessionID) !== attachment) return false;
    return run.attachments.delete(sessionID);
  }

  /** The one catch-up line, first in the chat: read from the daemon's feature counts and the run's live state (read only). */
  private catchUp(run: ActiveRun, attachment: Attachment): void {
    const line = (features: { readonly cachedFeatureCount: number; readonly totalFeatureCount: number } | null): string =>
      catchUpLine({
        features,
        task: run.progress.taskProgress,
        stage: run.progress.currentStage,
        costUsd: this.deps.costUsd?.() ?? null,
      });
    if (!this.deps.features) {
      attachment.queue.push(line(null));
      attachment.open = true;
      return;
    }
    this.deps.features().then(
      (features) => {
        attachment.queue.unshift(line(features));
        attachment.open = true;
        this.drain(attachment);
      },
      () => {
        attachment.queue.unshift(line(null));
        attachment.open = true;
        this.drain(attachment);
      },
    );
  }

  private fanOut(run: ActiveRun, lines: readonly string[]): void {
    for (const line of lines) {
      for (const attachment of run.attachments.values()) {
        attachment.queue.push(line);
        this.drain(attachment);
      }
    }
  }

  private drain(attachment: Attachment): void {
    if (!attachment.open || !attachment.write) return;
    while (attachment.queue.length > 0) attachment.write(attachment.queue.shift() as string);
  }

  /** The turn's writer: its queued lines go out now, in order; the turn ends with the run, or when it is interrupted. */
  private bind(run: ActiveRun, sessionID: string, attachment: Attachment, write: (line: string) => void, interrupted?: AbortSignal): Promise<Outcome> {
    attachment.write = write;
    this.drain(attachment);
    const closing = run.end.then((outcome) => (attachment.primary ? outcome : { text: outcome.text }));
    if (!interrupted) return closing;
    const stopped = new Promise<Outcome>((resolve) => {
      const stop = (): void => {
        if (!this.release(run, sessionID, attachment)) return;
        run.interrupted.add(sessionID);
        resolve({ text: "" });
      };
      if (interrupted.aborted) stop();
      else interrupted.addEventListener("abort", stop, { once: true });
    });
    return Promise.race([closing, stopped]);
  }

  /** The recovery card, once per key, in the first chat that attaches. */
  private attachCard(sessionID: string): void {
    const key = this.cardKey;
    if (key === null || this.cardPosted.has(key) || !this.deps.recoveryOffer) return;
    this.cardPosted.add(key);
    const text = "This run was resumed after a restart. Continue, or retry it from where it stopped. Progress shows here.";
    this.deps
      .recoveryOffer(text, key)
      .then((outcome) => this.deps.speak(sessionID, outcome))
      .catch((error: unknown) => this.deps.log("planning_follow.recovery_card_failed", { error: String(error) }));
  }

  private newRun(): ActiveRun {
    let resolveEnd: (outcome: Outcome) => void = () => undefined;
    const end = new Promise<Outcome>((resolve) => {
      resolveEnd = resolve;
    });
    return {
      progress: new LiveProgress({ ...(this.deps.costUsd ? { costUsd: this.deps.costUsd } : {}) }),
      startedAt: this.now(),
      attachments: new Map(),
      interrupted: new Set(),
      startLines: [],
      end,
      resolveEnd,
      ended: false,
      failedBy: "project:",
      timer: undefined,
    };
  }

  private arm(run: ActiveRun): void {
    if (run.timer) clearTimeout(run.timer);
    run.timer = setTimeout(() => this.finish(run), this.deps.idleCloseMs ?? 30 * 60_000);
  }

  private finish(run: ActiveRun): void {
    if (run.ended) return;
    run.ended = true;
    if (run.timer) clearTimeout(run.timer);
    if (this.run === run) this.run = null;
    const end = run.progress.result;
    const took = formatElapsed(this.now() - run.startedAt);
    if (end?.kind === "question") this.lastQuestionEndedAt = this.now();
    const outcome: Promise<Outcome> | Outcome =
      end?.kind === "question"
        ? this.questionOutcome(end.text, end.card)
        : end?.kind === "built"
          ? this.buildOutcome(run, end.text)
          : end?.kind === "failed"
          ? this.failedOutcome(`${end.text}\nSay /retry to run it again from where it stopped. (Ran ${took}.)`, run.failedBy, run.progress.repairBlock)
          : end?.kind === "done"
            ? { text: `${end.text} (${took} in this view.)` }
            : { text: `Stopped watching the plan after ${took} with no news. Check the Reef, or say /retry.` };
    void Promise.resolve(outcome).then(run.resolveEnd);
  }

  /** Closes the follow turn with a native question dock call so the user can answer immediately. */
  private async questionOutcome(text: string, card: QuestionCard): Promise<Outcome> {
    if (!this.deps.questionOffer) return { text };
    try {
      const offered = await this.deps.questionOffer(text, card);
      return offered.question ? { text: offered.text, question: offered.question } : { text: offered.text };
    } catch (error) {
      this.deps.log("planning_follow.question_offer_failed", { error: String(error) });
      return { text };
    }
  }

  /** How the build ended, kept in the chat. Only a turn that is still there takes the words: otherwise they stay kept. */
  private async buildOutcome(run: ActiveRun, text: string): Promise<Outcome> {
    if (run.attachments.size === 0) return { text };
    try {
      const words = await this.deps.buildWords?.();
      if (words === undefined) return { text };
      return words === null ? { text: "" } : { text: words.text, posted: words.shown };
    } catch (error) {
      this.deps.log("planning_follow.build_words_failed", { error: String(error) });
      return { text };
    }
  }

  /** The closing text of a failed run, with the retry card when one can be offered. */
  private async failedOutcome(text: string, failureKey: string, repair: { readonly stopped: { readonly text: string; readonly accept: { readonly enabled: boolean } } | null } | null = null): Promise<Outcome> {
    const stopped = repair?.stopped;
    if (stopped && this.deps.repairStopOffer) {
      try {
        const offered = await this.deps.repairStopOffer(stopped.text, failureKey, stopped.accept.enabled);
        return offered.question ? { text: stopped.text, question: offered.question } : { text: stopped.text };
      } catch (error) {
        this.deps.log("planning_follow.repair_stop_failed", { error: String(error) });
      }
    }
    if (!this.deps.retryOffer) return { text };
    try {
      const offered = await this.deps.retryOffer(text, failureKey);
      return offered.question ? { text, question: offered.question } : { text };
    } catch (error) {
      this.deps.log("planning_follow.retry_offer_failed", { error: String(error) });
      return { text };
    }
  }
}
