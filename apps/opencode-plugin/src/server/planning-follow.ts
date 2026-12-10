import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { formatElapsed, LiveProgress } from "./live-progress.js";
import { failureKeyOf } from "./retry-dedupe.js";
import type { TurnOutcome } from "./turn.js";

/**
 * Shows a planning run that started outside a chat turn (the approval, a retry from the command line, a restart after a
 * daemon change) as one live "Updates" turn: current step with a timer, each model call, token and cost ticks, the soft
 * limit notice, and how it ended with its duration. It opens when the first non-discovery `pipeline.stage started`
 * arrives and nobody else is already streaming, and closes on `plan_preview`, `pipeline.failed` or a stage complete of
 * `planning`. A run that goes quiet for `idleCloseMs` (no events at all) closes too, so a turn never hangs forever.
 */
export interface FollowDeps {
  readonly client: Pick<HarnessdClient, "on" | "off">;
  readonly sessions: () => readonly string[];
  readonly busy: () => boolean;
  /** Starts a scripted turn on this session with the follow outcome. */
  readonly speak: (sessionID: string, outcome: TurnOutcome) => Promise<void>;
  readonly accepts: (event: HarnessdEvent) => boolean;
  /** Offers the retry card a failed run ends with (B3.1). Without it the follow says how to retry in text only. */
  readonly retryOffer?: (failure: string, failureKey: string) => Promise<TurnOutcome>;
  readonly costUsd?: () => number | null;
  readonly log: PluginLog;
  readonly now?: () => number;
  readonly idleCloseMs?: number;
}

export class PlanningFollower {
  private active = false;
  private readonly listener = (event: HarnessdEvent): void => this.onEvent(event);

  constructor(private readonly deps: FollowDeps) {}

  start(): void {
    this.deps.client.on("event", this.listener);
  }

  stop(): void {
    this.deps.client.off("event", this.listener);
  }

  private onEvent(event: HarnessdEvent): void {
    if (this.active || !this.deps.accepts(event) || event.type !== "pipeline.stage") return;
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const live = payload.status === "started" || payload.status === "running";
    if (!live || payload.stage === "discovery" || typeof payload.stage !== "string") return;
    const session = this.deps.sessions().at(-1);
    if (!session || this.deps.busy()) return;
    this.active = true;
    const progress = new LiveProgress({ ...(this.deps.costUsd ? { costUsd: this.deps.costUsd } : {}) });
    const lead = progress.ingest(event, (this.deps.now ?? Date.now)());
    void this.deps
      .speak(session, { text: "", follow: { run: (write) => this.run(progress, lead, write) } })
      .catch((error: unknown) => this.deps.log("planning_follow.failed", { error: String(error) }))
      .finally(() => {
        this.active = false;
      });
  }

  /** The closing text of a failed run, with the retry card when one can be offered. */
  private async failedOutcome(text: string, failureKey: string): Promise<{ text: string; question?: TurnOutcome["question"] }> {
    if (!this.deps.retryOffer) return { text };
    try {
      const offered = await this.deps.retryOffer(text, failureKey);
      return offered.question ? { text, question: offered.question } : { text };
    } catch (error) {
      this.deps.log("planning_follow.retry_offer_failed", { error: String(error) });
      return { text };
    }
  }

  private run(
    progress: LiveProgress,
    lead: readonly string[],
    write: (line: string) => void,
  ): Promise<{ text: string; question?: TurnOutcome["question"] }> {
    const now = this.deps.now ?? Date.now;
    const startedAt = now();
    const idleCloseMs = this.deps.idleCloseMs ?? 30 * 60_000;
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // The event that ended the run, for the retry card and the native form to agree on one failure (B4.3).
      let failedBy = "project:";
      const finish = (): void => {
        this.deps.client.off("event", onEvent);
        if (timer) clearTimeout(timer);
        const end = progress.result;
        const took = formatElapsed(now() - startedAt);
        if (end?.kind === "failed") {
          void this.failedOutcome(`${end.text}\nSay /retry to run it again from where it stopped. (Ran ${took}.)`, failedBy).then(resolve);
        }
        else if (end?.kind === "done") resolve({ text: `${end.text} (${took} in this view.)` });
        else resolve({ text: `Stopped watching the plan after ${took} with no news. Check the Reef, or say /retry.` });
      };
      const arm = (): void => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(finish, idleCloseMs);
      };
      const onEvent = (event: HarnessdEvent): void => {
        if (!this.deps.accepts(event)) return;
        arm();
        for (const line of progress.ingest(event, now())) write(line);
        if (progress.result) {
          if (progress.result.kind === "failed") failedBy = failureKeyOf(event);
          finish();
        }
      };
      for (const line of lead) write(line);
      arm();
      this.deps.client.on("event", onEvent);
    });
  }
}
