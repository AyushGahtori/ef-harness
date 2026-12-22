import type { ActiveProjectRuntime, ProjectRuntimeManager } from "../project/project-runtime.js";
import { MAX_CLAIM_ATTEMPTS, RunClaimStore, type RunClaim } from "./run-claims.js";

export interface ChatTurnReplay {
  readonly opId: string;
  readonly text: string;
  readonly target: string | null;
  readonly mode: "discovery" | "steering" | "chat" | "revision" | "work";
  /** The chat thread the turn belongs to, as recorded on its run claim. Null when the request carried none. */
  readonly threadId?: string | null;
}

export interface RecoveryPorts {
  readonly projectRuntime: ProjectRuntimeManager;
  /** True while this process is running the op (a live request, or a recovery run). Recovery never doubles it. */
  isLive(opId: string): boolean;
  isPipelineRunning(): boolean;
  /** Re-runs a chat turn with the same op id. Resolves when the turn is complete. */
  replayChatTurn(runtime: ActiveProjectRuntime, replay: ChatTurnReplay): Promise<unknown>;
  /** Registers recovery work so a retry with the same op id joins it instead of starting a second run. */
  adopt(opId: string, promise: Promise<unknown>): void;
  /** The reply of a steering message whose routing finished before the crash, if any. */
  routedReply(runtime: ActiveProjectRuntime, messageId: string): string | null;
  resumePipeline(runtime: ActiveProjectRuntime): Promise<unknown>;
  emit(type: string, payload: Record<string, unknown>): void;
  log(level: "info" | "warn" | "error", msg: string, fields: Record<string, unknown>): void;
}

export interface RecoveryReport {
  readonly projectId: string;
  readonly resumedTurns: readonly string[];
  readonly completedTurns: readonly string[];
  readonly gaveUp: readonly string[];
  readonly pipelineResumed: boolean;
  readonly buildWaitingForResume: boolean;
  readonly interruptedRows: number;
}

export const RECOVERY_GAVE_UP_TEXT =
  "This reply was interrupted more than once, so it was not tried again. Your message is saved; send it again if you still want an answer.";

export const RECOVERY_SUPERSEDED_TEXT =
  "This reply was interrupted. A later message has been answered since, so it was not repeated.";

/** A reply is replayed once: the first run and one replay (S8). */
export const MAX_TURN_ATTEMPTS = 2;

/**
 * Startup recovery for one project: every claim a crash left open is handled by kind.
 *  - discovery or steering turn: run the same step again with the same op id (the user row and the assistant row
 *    already exist, so the transcript reads as one answer), or finish it from what was recorded;
 *  - pipeline stage: resume from the last checkpoint;
 *  - build: never auto-run. The welcome-back form offers Resume, Review or Stop.
 * Each claim gets MAX_CLAIM_ATTEMPTS tries, then the turn ends with an honest failure and an event.
 */
export class StartupRecovery {
  /** The replay started last. Replays run one after the other, never side by side. */
  private queue: Promise<unknown> | null = null;

  constructor(private readonly ports: RecoveryPorts) {}

  recover(runtime: ActiveProjectRuntime): RecoveryReport {
    const claims = new RunClaimStore(runtime.stateDb);
    const open = claims.listOpen(runtime.projectId);
    const resumedTurns: string[] = [];
    const completedTurns: string[] = [];
    const gaveUp: string[] = [];
    let pipelineResumed = false;
    let buildWaitingForResume = false;

    const turnClaims = open.filter(
      (claim) => (claim.kind === "discovery_turn" || claim.kind === "steering_turn") && claim.opId !== null,
    );
    const keep = new Set(turnClaims.map((claim) => claim.opId as string));
    const interruptedRows = this.ports.projectRuntime.markStreamingTurnsInterrupted(keep);

    for (const claim of open) {
      if (claim.kind === "discovery_turn" || claim.kind === "steering_turn") {
        if (claim.opId === null) {
          claims.release(claim.id, "abandoned");
          continue;
        }
        if (this.ports.isLive(claim.opId)) continue;
        const outcome = this.recoverTurn(runtime, claims, claim);
        if (outcome === "resumed") resumedTurns.push(claim.opId);
        else if (outcome === "completed") completedTurns.push(claim.opId);
        else if (outcome === "gave_up") gaveUp.push(claim.opId);
      } else if (claim.kind === "pipeline_stage") {
        if (this.ports.isPipelineRunning()) continue;
        if (claim.attempts >= MAX_CLAIM_ATTEMPTS) {
          claims.release(claim.id, "abandoned");
          this.ports.emit("recovery.gave_up", {
            projectId: runtime.projectId,
            kind: claim.kind,
            claimId: claim.id,
            attempts: claim.attempts,
          });
          gaveUp.push(claim.id);
          continue;
        }
        claims.noteAttempt(claim.id);
        pipelineResumed = true;
        this.ports.log("info", "recovery.pipeline_resume", { projectId: runtime.projectId, claimId: claim.id });
        // The chat learns of it on the bus: its live view attaches, and it offers Continue / Retry once (B10).
        this.ports.emit("recovery.pipeline_resumed", { projectId: runtime.projectId, claimId: claim.id });
        void this.ports.resumePipeline(runtime).catch((error: unknown) => {
          this.ports.log("error", "recovery.pipeline_resume_failed", {
            projectId: runtime.projectId,
            cause: error instanceof Error ? error.message : "unknown",
          });
        });
      } else {
        // A build never resumes by itself: the welcome-back form asks the person.
        claims.release(claim.id, "abandoned");
        buildWaitingForResume = true;
        this.ports.emit("recovery.build_waiting", { projectId: runtime.projectId, claimId: claim.id });
      }
    }

    const report: RecoveryReport = {
      projectId: runtime.projectId,
      resumedTurns,
      completedTurns,
      gaveUp,
      pipelineResumed,
      buildWaitingForResume,
      interruptedRows,
    };
    if (open.length > 0 || interruptedRows > 0) {
      this.ports.log("info", "recovery.report", { ...report });
    }
    return report;
  }

  private recoverTurn(
    runtime: ActiveProjectRuntime,
    claims: RunClaimStore,
    claim: RunClaim,
  ): "resumed" | "completed" | "gave_up" {
    const opId = claim.opId as string;
    const projectRuntime = this.ports.projectRuntime;
    const assistant = projectRuntime.turnByOp(opId, "assistant");
    if (assistant?.status === "complete") {
      claims.release(claim.id, "complete");
      return "completed";
    }
    if (claim.kind === "steering_turn") {
      const reply = this.ports.routedReply(runtime, opId);
      if (reply !== null) {
        projectRuntime.completeAssistantTurn(opId, { text: reply });
        claims.release(claim.id, "complete");
        return "completed";
      }
    }
    if (this.answeredSince(opId)) {
      projectRuntime.completeAssistantTurn(opId, { text: RECOVERY_SUPERSEDED_TEXT, meta: { kind: "recovery_superseded" } });
      claims.release(claim.id, "abandoned");
      return "completed";
    }
    if (claim.attempts >= MAX_TURN_ATTEMPTS) {
      projectRuntime.completeAssistantTurn(opId, {
        text: RECOVERY_GAVE_UP_TEXT,
        meta: { kind: "recovery_gave_up", attempts: claim.attempts },
      });
      claims.release(claim.id, "abandoned");
      this.ports.emit("recovery.gave_up", {
        projectId: runtime.projectId,
        kind: claim.kind,
        opId,
        attempts: claim.attempts,
      });
      return "gave_up";
    }
    claims.noteAttempt(claim.id);
    const payload = claim.payload;
    const replay: ChatTurnReplay = {
      opId,
      text: typeof payload.text === "string" ? payload.text : (projectRuntime.turnByOp(opId, "user")?.text ?? ""),
      target: typeof payload.target === "string" ? payload.target : null,
      mode:
        payload.mode === "steering" || payload.mode === "chat" || payload.mode === "discovery" || payload.mode === "revision" || payload.mode === "work"
          ? payload.mode
          : claim.kind === "steering_turn"
            ? "steering"
            : "discovery",
      threadId: typeof payload.threadId === "string" && payload.threadId.length > 0 ? payload.threadId : null,
    };
    this.ports.log("info", "recovery.turn_resume", { projectId: runtime.projectId, opId, attempt: claim.attempts + 1 });
    const start = () => this.ports.replayChatTurn(runtime, replay);
    const run = (this.queue ? this.queue.then(start) : start())
      .then(() => {
        this.ports.emit("recovery.turn_resumed", { projectId: runtime.projectId, opId });
      })
      .catch((error: unknown) => {
        this.ports.log("error", "recovery.turn_failed", {
          projectId: runtime.projectId,
          opId,
          cause: error instanceof Error ? error.message : "unknown",
        });
      });
    this.queue = run;
    this.ports.adopt(opId, run);
    return "resumed";
  }

  /** Whether a message sent after this one already has its answer. */
  private answeredSince(opId: string): boolean {
    const mine = this.ports.projectRuntime.turnByOp(opId, "user");
    if (!mine) return false;
    return this.ports.projectRuntime
      .listTurns()
      .some((turn) => turn.role === "assistant" && turn.status === "complete" && turn.opId !== opId && turn.seq > mine.seq);
  }
}
