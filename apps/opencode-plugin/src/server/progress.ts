import { estimateLine } from "./plan-flow.js";
import path from "node:path";
import type { HarnessdClient, HarnessdEvent } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";
import { failureHint } from "./live-progress.js";
import { planTitles } from "./plan-titles.js";
import { reasonSentence } from "./reason-text.js";
import { PLAN_ONLY_TEXT } from "../gui/view-model.js";
import { isPlanOnlyProject } from "./discovery-notes.js";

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
export function milestoneFor(event: HarnessdEvent, titles: ReadonlyMap<string, string> = new Map()): Milestone | null {
  const payload = rec(event.payload);
  // The plan's title for a task, when known, reads better than its id.
  const taskName = titles.get(named(payload) ?? "") ?? named(payload);
  const type = event.type;
  const stage = typeof payload.stage === "string" ? payload.stage : "";
  switch (type) {
    case "pipeline.stage":
      if (payload.status === "complete" && stage === "architecture") {
        const components = typeof payload.nodeCount === "number" ? ` (${String(payload.nodeCount)} components)` : "";
        return { key: "stage:architecture:complete", type, text: `Architecture ready${components}. Opening it in the Canvas panel — or type /canvas.` };
      }
      if (payload.status === "complete" && stage !== "discovery") {
        return { key: `stage:${stage}:complete`, type, text: `${label(stage)} complete` };
      }
      if (payload.status === "failed") return { key: `stage:${stage}:failed`, type, text: `${label(stage)} failed` };
      if (payload.status === "slow") {
        const minutes = typeof payload.elapsedMs === "number" ? Math.max(1, Math.round(payload.elapsedMs / 60_000)) : null;
        const so = minutes === null ? "" : ` (${String(minutes)} min so far, still working)`;
        return { key: `stage:${stage}:slow`, type, text: `${label(stage)} is taking longer than usual…${so}` };
      }
      if (payload.status === "retrying") {
        return { key: `stage:${stage}:retrying`, type, text: typeof payload.message === "string" ? payload.message : `${label(stage)} stalled. Restarting the stuck part.` };
      }
      return null;
    case "pipeline.plan_preview": {
      const tasks = typeof payload.taskCount === "number" ? `${payload.taskCount} tasks` : "plan";
      const workers = typeof payload.peakWorkers === "number" ? `, up to ${payload.peakWorkers} workers` : "";
      return { key: `plan:${String(payload.planId ?? event.seq)}`, type, text: `Plan ready (${tasks}${workers}). ${estimateLine(payload) === undefined ? "" : `${estimateLine(payload)}. `}Waiting for your Start build.` };
    }
    case "pipeline.failed":
      return { key: `pipeline.failed:${event.seq}`, type, text: `Planning stopped at ${label(stage || "a stage")}: ${failureHint(String(payload.message ?? payload.reason ?? "unknown error"))} Say /retry to run it again from where it stopped.${failureDetails(payload)}` };
    case "build.wave_scheduled":
      return { key: `wave:${String(payload.wave ?? payload.waveId ?? event.seq)}`, type, text: `Wave ${String(payload.wave ?? payload.waveId ?? "")} scheduled`.trim() };
    case "build.task_accepted":
      return { key: `accepted:${named(payload) ?? event.seq}`, type, text: `Task ${taskName ?? ""} accepted`.replace("  ", " ") };
    case "build.task_failed":
      {
      const reason = typeof payload.reason === "string" ? payload.reason : typeof payload.stage === "string" ? payload.stage : "";
      return { key: `failed:${event.seq}`, type, text: `Task ${taskName ?? ""} failed${reason ? `. ${reasonSentence(reason)}` : ""}`.replace("  ", " ") };
    }
    case "build.unguarded_setup":
      return { key: "setup.unguarded", type, text: String(payload.message ?? "") };
    case "build.install_needs_permission":
      return { key: "install.permission", type, text: String(payload.detail ?? "This project needs packages installed. Allow it with /build install.") };
    case "build.install_failed":
      return { key: `install.failed:${event.seq}`, type, text: `Packages could not be installed: ${String(payload.detail ?? "")}`.slice(0, 400) };
    case "build.merge_resolved":
      return { key: `merged:${event.seq}`, type, text: `Merged overlapping work on ${String((payload.files as string[] | undefined)?.join(", ") ?? "shared files")}` };
    case "task.parked":
      return { key: `parked:${event.seq}`, type, text: `Task ${taskName ?? ""} needs you`.replace("  ", " ") };
    case "build.paused":
      return { key: `paused:${event.seq}`, type, text: typeof payload.message === "string" ? payload.message : "Build paused" };
    case "build.stopped":
      return { key: `stopped:${event.seq}`, type, text: "Build stopped" };
    case "recovery.unexpected_end":
      return { key: `unexpected_end:${String(event.seq)}`, type, text: String(payload.message ?? "") };
    case "build.failed":
      return { key: `build.failed:${String(event.seq)}`, type, text: String(payload.message ?? "The build stopped.") };
    case "build.completed": {
      // Stopped and paused builds have their own lines. A build that paused itself on held work says so here.
      if (payload.status === "paused" && (Number(payload.waitingTasks) > 0 || payload.finalCheckUnrun === true)) {
        return { key: `build.completed:${String(event.seq)}`, type, text: String(payload.message) };
      }
      if (payload.status === "stopped" || payload.status === "paused") return null;
      const accepted = Array.isArray(payload.acceptedTaskIds) ? payload.acceptedTaskIds.length : null;
      const failed = Array.isArray(payload.failedTaskIds) ? payload.failedTaskIds.length : 0;
      const tasks = (n: number): string => `${String(n)} task${n === 1 ? "" : "s"}`;
      const head =
        payload.status === "failed"
          ? failed > 0 ? `Build finished with ${String(failed)} failed task${failed === 1 ? "" : "s"}.` : "Build finished with problems."
          : accepted === null ? "Build complete" : `Build complete: ${tasks(accepted)} accepted, ${String(failed)} failed.`;
      const next = payload.readyToLand === true ? " Use the card below, or /land, to put it in your folder." : "";
      // One line per finished build: a later build of the same window says so too.
      const skipped = (payload.behaviour as { notTested?: readonly { title?: unknown }[] } | undefined)?.notTested ?? [];
      const named = `${skipped.slice(0, 12).map((feature) => String(feature.title)).join(", ")}${skipped.length > 12 ? `, and ${String(skipped.length - 12)} more` : ""}`;
      const untried = payload.needsInstall === true ? " The app was not installed or tried." : skipped.length > 0 ? ` Not tried: ${named}.` : "";
      return { key: `build.completed:${String(event.seq)}`, type, text: `${head}${untried}${next}` };
    }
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

  private titles: ReadonlyMap<string, string> = new Map();
  private loading = false;

  /** A task the titles do not cover yet: read the plan again. This line keeps the id, later ones get the title. */
  private loadTitles(payload: Record<string, unknown>): void {
    const id = named(payload);
    if (this.loading || id === undefined || this.titles.has(id)) return;
    this.loading = true;
    void planTitles(this.client).then((titles) => {
      this.titles = titles;
      this.loading = false;
    });
  }

  private stoppedAfterFailure = false;

  private onEvent(event: HarnessdEvent): void {
    if (!this.accepts(event)) return;
    if (event.type.startsWith("build.task_") || event.type === "task.parked") this.loadTitles(rec(event.payload));
    let milestone = milestoneFor(event, this.titles);
    if (event.type === "pipeline.failed") this.stoppedAfterFailure = true;
    else if (this.stoppedAfterFailure && event.type === "pipeline.stage") {
      // A stage starting after a failure is a retry (from the form, /retry or a script): say so, even though nothing in the chat started it.
      const payload = rec(event.payload);
      if (payload.status === "started" && payload.stage !== "discovery") {
        this.stoppedAfterFailure = false;
        milestone = { key: `resumed:${event.seq}`, type: "pipeline.resumed", text: `Planning resumed from where it stopped (${label(String(payload.stage ?? "a stage"))}). Progress is shown live below.` };
      }
    }
    if (!milestone || this.posted.has(milestone.key)) return;
    this.posted.add(milestone.key);
    this.milestones.push(milestone);
    this.onMilestone?.(milestone, event);
    let line: Milestone = milestone;
    this.chain = this.chain.then(async () => {
      // The event does not say whether the owner wanted code, so ask before telling them a build is waiting.
      if (line.type === "pipeline.plan_preview" && (await isPlanOnlyProject(this.client))) line = { ...line, text: `${PLAN_ONLY_TEXT}.` };
      for (const sessionID of this.sessions()) {
        try {
          await this.post({
            sessionID,
            text: `[EF] ${line.text}`,
            description: line.text,
            metadata: { ef: true, event: line.type, seq: event.seq },
            resume: false,
          });
          this.log("progress.posted", { sessionID, type: line.type, text: line.text });
        } catch (error) {
          this.log("progress.post_failed", { sessionID, type: line.type, error: String(error) });
        }
      }
    });
  }
}

/** The profile's log folder: EF_HARNESS_PROFILE when set, else the dev profile under LOCALAPPDATA. Null when neither is known. */
export function logsFolder(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.EF_HARNESS_PROFILE && env.EF_HARNESS_PROFILE.length > 0) return path.join(env.EF_HARNESS_PROFILE, "logs");
  if (env.LOCALAPPDATA && env.LOCALAPPDATA.length > 0) return path.join(env.LOCALAPPDATA, "EFHarness-dev", "logs");
  return null;
}

/** Where to look when a stage failed: the saved failure packet, and the log every EF component writes. */
export function failureDetails(payload: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): string {
  const packet = typeof payload.failurePacketPath === "string" && payload.failurePacketPath.length > 0 ? payload.failurePacketPath : null;
  const logs = logsFolder(env);
  const parts = [packet ? `Details: ${packet}` : null, logs ? `Logs: ${path.join(logs, "harnessd.jsonl")}` : null].filter((part): part is string => part !== null);
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}
