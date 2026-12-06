import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";

export interface Milestone {
  readonly key: string;
  readonly text: string;
  readonly type: string;
}

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const label = (stage: string): string => stage.replaceAll("_", " ");
const named = (payload: Record<string, unknown>): string | undefined => {
  for (const key of ["title", "taskTitle", "name", "taskId", "task", "id"]) {
    const value = payload[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
};

/** Pure mapping from a harnessd event to the line shown in the transcript, or null when it is not a milestone. */
export function milestoneFor(event: HarnessdEvent): Milestone | null {
  const payload = rec(event.payload);
  const type = event.type;
  const stage = typeof payload.stage === "string" ? payload.stage : "";
  switch (type) {
    case "pipeline.stage":
      if (payload.status === "complete" && stage !== "discovery") {
        return { key: `stage:${stage}:complete`, type, text: `${label(stage)} complete` };
      }
      if (payload.status === "failed") return { key: `stage:${stage}:failed`, type, text: `${label(stage)} failed` };
      return null;
    case "pipeline.plan_preview": {
      const tasks = typeof payload.taskCount === "number" ? `${payload.taskCount} tasks` : "plan";
      const workers = typeof payload.peakWorkers === "number" ? `, up to ${payload.peakWorkers} workers` : "";
      return { key: `plan:${String(payload.planId ?? event.seq)}`, type, text: `Plan ready (${tasks}${workers}). Waiting for your Start build.` };
    }
    case "pipeline.failed":
      return { key: `pipeline.failed:${event.seq}`, type, text: `Planning stopped at ${label(stage || "a stage")}: ${String(payload.message ?? payload.reason ?? "unknown error")}` };
    case "build.wave_scheduled":
      return { key: `wave:${String(payload.wave ?? payload.waveId ?? event.seq)}`, type, text: `Wave ${String(payload.wave ?? payload.waveId ?? "")} scheduled`.trim() };
    case "build.task_accepted":
      return { key: `accepted:${named(payload) ?? event.seq}`, type, text: `Task ${named(payload) ?? ""} accepted`.replace("  ", " ") };
    case "build.task_failed":
      return { key: `failed:${event.seq}`, type, text: `Task ${named(payload) ?? ""} failed`.replace("  ", " ") };
    case "task.parked":
      return { key: `parked:${event.seq}`, type, text: `Task ${named(payload) ?? ""} needs you`.replace("  ", " ") };
    case "build.paused":
      return { key: `paused:${event.seq}`, type, text: "Build paused" };
    case "build.stopped":
      return { key: `stopped:${event.seq}`, type, text: "Build stopped" };
    case "build.completed":
      return { key: "build.completed", type, text: "Build complete" };
    default:
      return null;
  }
}

export interface SyntheticPoster {
  (input: { sessionID: string; text: string; description: string; metadata: Record<string, string | number | boolean>; resume: false }): Promise<unknown>;
}

/**
 * Milestones go into the transcript as synthetic items with `resume:false`, so they never start the agent
 * and never cost a model call (plan section 5, D4). OpenCode keeps such items in the session inbox and
 * delivers them with the next run (spike S3), so they appear in the transcript on the user's next message.
 */
export class ProgressFeed {
  readonly milestones: Milestone[] = [];
  private readonly posted = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private readonly listener = (event: HarnessdEvent): void => this.onEvent(event);

  constructor(
    private readonly client: HarnessdClient,
    private readonly sessions: () => readonly string[],
    private readonly post: SyntheticPoster,
    private readonly log: PluginLog,
    private readonly onMilestone?: (milestone: Milestone, event: HarnessdEvent) => void,
    /** Fusion M1: only this folder's project's events (and daemon-wide ones) belong in this folder's sessions. */
    private readonly accepts: (event: HarnessdEvent) => boolean = () => true,
  ) {}

  start(): void {
    this.client.on("event", this.listener);
  }

  stop(): void {
    this.client.off("event", this.listener);
  }

  /** Resolves when everything queued so far has been posted (tests wait on this). */
  drain(): Promise<void> {
    return this.chain;
  }

  private onEvent(event: HarnessdEvent): void {
    if (!this.accepts(event)) return;
    const milestone = milestoneFor(event);
    if (!milestone || this.posted.has(milestone.key)) return;
    this.posted.add(milestone.key);
    this.milestones.push(milestone);
    this.onMilestone?.(milestone, event);
    this.chain = this.chain.then(async () => {
      for (const sessionID of this.sessions()) {
        try {
          await this.post({
            sessionID,
            text: `[EF] ${milestone.text}`,
            description: milestone.text,
            metadata: { ef: true, event: milestone.type, seq: event.seq },
            resume: false,
          });
          this.log("progress.posted", { sessionID, type: milestone.type, text: milestone.text });
        } catch (error) {
          this.log("progress.post_failed", { sessionID, type: milestone.type, error: String(error) });
        }
      }
    });
  }
}
