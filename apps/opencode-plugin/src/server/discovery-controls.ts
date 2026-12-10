import crypto from "node:crypto";
import type { DiscoveryState, ProjectStageId } from "../rpc.js";
import { PROJECT_STAGE_IDS } from "../rpc.js";
import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";

/**
 * The window's discovery controls (Vision section 4): one-click "accept recommended", the Autopilot toggle, and the
 * project stage. Each one is a real harnessd call (`discovery.acceptRecommended`, `discovery.autopilot`,
 * `discovery.setStage`, `discovery.controls`). Nothing here decides an answer: harnessd's engine does, and must-ask
 * questions stay with the person.
 */

export const STAGE_LABELS: Readonly<Record<ProjectStageId, DiscoveryState["stageLabel"]>> = {
  prototype: "Prototype",
  mvp: "MVP",
  production: "Production",
};

/** The must-ask classes Autopilot stops at, in the words the person reads (the engine's `MUST_ASK_CLASSES`). */
export const MUST_ASK_SUMMARY =
  "authentication and roles, payments, personal data, the core workflow, the deployment target, and anything that contradicts an earlier answer";

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** Reads `discovery.controls` into the status shape; anything malformed reads as null. */
export function readDiscoveryState(value: unknown): DiscoveryState | null {
  const body = rec(value);
  const stage = PROJECT_STAGE_IDS.find((id) => id === body.stage);
  if (!stage) return null;
  const autopilot = rec(body.autopilot);
  return {
    stage,
    stageLabel: STAGE_LABELS[stage],
    autopilot: {
      enabled: autopilot.enabled === true,
      halted: autopilot.halted === true,
      haltReason: typeof autopilot.haltReason === "string" ? autopilot.haltReason : null,
      remainingBlockers: count(autopilot.remainingBlockers),
    },
    batchId: typeof body.batchId === "string" ? body.batchId : null,
    recommendedOpen: count(body.recommendedOpen),
    mustAskOpen: count(body.mustAskOpen),
  };
}

/** What a change of the controls means for the next Autopilot pass: the same fingerprint means nothing new to decide. */
export function controlsFingerprint(state: DiscoveryState): string {
  return [state.stage, state.batchId ?? "-", String(state.recommendedOpen), String(state.mustAskOpen)].join("|");
}

export interface AcceptResult {
  /** Recommended answers harnessd settled in the open decisions. */
  readonly accepted: number;
  /** Must-ask questions harnessd held open. */
  readonly heldMustAsk: number;
  /** The harnessd answer, for the caller to render with the next question card. */
  readonly raw: Record<string, unknown>;
  readonly text: string;
}

export function acceptSummary(accepted: number, heldMustAsk: number): string {
  if (accepted === 0 && heldMustAsk === 0) return "Nothing was open to accept.";
  const head = accepted > 0 ? `Accepted ${accepted} recommended ${plural(accepted, "answer", "answers")}.` : "No recommended answers were left to accept.";
  if (heldMustAsk === 0) return head;
  return `${head} ${heldMustAsk} must-ask ${plural(heldMustAsk, "question stays", "questions stay")} open for you.`;
}

export function stageSummary(result: { readonly changed: boolean; readonly label: string; readonly banner: string | null; readonly reopened: readonly string[] }): string {
  if (!result.changed) return `The project stage is already ${result.label}.`;
  const reopened = result.reopened.length;
  const reopenNote = reopened > 0 ? ` ${reopened} ${plural(reopened, "decision", "decisions")} reopened for this stage.` : "";
  return `Project stage set to ${result.label}. Future recommendations follow it.${reopenNote}`;
}

export interface DiscoveryFlowHost {
  readonly client: HarnessdClient;
  readonly log: PluginLog;
  /** The EF session most recently active in this folder: the thread a call made without one is for (B4.1). */
  readonly recentThread?: () => string | undefined;
}

/**
 * Autopilot, accept-all and the stage over one harnessd connection. `continueAutopilot` is the continuation: it runs
 * `discovery.autopilot` again only when the open decisions changed (a person answered, or a stage moved them), and never
 * while the toggle is off. It runs one pass at a time, so a burst of card events cannot start overlapping passes.
 */
export class DiscoveryFlow {
  private running = false;
  private pending = false;
  private lastFingerprint: string | null = null;
  /** Set by turning Autopilot off: no pass starts after it, even one already queued. */
  private stopRequested = false;

  constructor(private readonly host: DiscoveryFlowHost) {}

  /** The `threadId` a call carries: the session named, else the folder's most recent EF session, else none. */
  private threadParams(threadId?: string): { threadId?: string } {
    const thread = threadId ?? this.host.recentThread?.();
    return thread ? { threadId: thread } : {};
  }

  async controls(threadId?: string): Promise<DiscoveryState | null> {
    return readDiscoveryState(await this.host.client.call("discovery.controls", { ...this.threadParams(threadId) }, { timeoutMs: 30_000 }));
  }

  /** `discovery.acceptRecommended` with the scope `/accept` uses. Must-ask questions are never included. */
  async acceptRecommended(threadId?: string): Promise<AcceptResult> {
    const raw = rec(
      await this.host.client.call(
        "discovery.acceptRecommended",
        { scope: "open", includeMustAsk: false, ...this.threadParams(threadId) },
        { opId: `gui-accept-${crypto.randomUUID()}`, timeoutMs: 120_000 },
      ),
    );
    const accepted = Array.isArray(raw.delegatedCriterionIds) ? raw.delegatedCriterionIds.length : 0;
    const heldMustAsk = Array.isArray(raw.held) ? raw.held.length : 0;
    return { accepted, heldMustAsk, raw, text: acceptSummary(accepted, heldMustAsk) };
  }

  /**
   * `discovery.autopilot {enabled}`. Turning it on runs one pass now and records what it left, so the continuation does
   * not repeat that pass. Turning it off sets the stop flag first, so no further pass starts after this call.
   */
  async setAutopilot(enabled: boolean, threadId?: string): Promise<{ readonly enabled: boolean; readonly raw: Record<string, unknown> }> {
    this.stopRequested = !enabled;
    this.lastFingerprint = null;
    const raw = rec(await this.host.client.call("discovery.autopilot", { enabled, ...this.threadParams(threadId) }, { timeoutMs: 120_000 }));
    const after = enabled ? await this.controls().catch(() => null) : null;
    this.lastFingerprint = after ? controlsFingerprint(after) : null;
    return { enabled, raw };
  }

  /** `discovery.setStage {stage}`. Criteria the new stage asks about reopen; the result says how many. */
  async setStage(stage: unknown, threadId?: string): Promise<Record<string, unknown>> {
    if (typeof stage !== "string" || !(PROJECT_STAGE_IDS as readonly string[]).includes(stage)) {
      throw new Error(`stage must be one of ${PROJECT_STAGE_IDS.join(", ")}`);
    }
    this.lastFingerprint = null;
    return rec(await this.host.client.call("discovery.setStage", { stage, ...this.threadParams(threadId) }, { timeoutMs: 30_000 }));
  }

  /**
   * One Autopilot pass when there is something new to decide and the toggle is on. A pass that halts on a must-ask
   * leaves the question open; the next pass starts when a person answers (the fingerprint changes).
   */
  async continueAutopilot(): Promise<void> {
    if (this.running) {
      this.pending = true;
      return;
    }
    this.running = true;
    try {
      for (let round = 0; round < 5; round += 1) {
        this.pending = false;
        if (this.stopRequested) return;
        const before = await this.controls();
        if (!before?.autopilot.enabled || this.stopRequested) return;
        const key = controlsFingerprint(before);
        if (key === this.lastFingerprint) {
          if (!this.pending) return;
          continue;
        }
        if (before.recommendedOpen === 0) {
          this.lastFingerprint = key;
          if (!this.pending) return;
          continue;
        }
        const result = rec(await this.host.client.call("discovery.autopilot", { enabled: true, ...this.threadParams() }, { timeoutMs: 120_000 }));
        const state = rec(result.autopilotState);
        const settled = Array.isArray(state.settledCriterionIds) ? state.settledCriterionIds.length : 0;
        this.host.log("autopilot.pass", { settled, halted: state.halted === true, haltReason: state.haltReason ?? null });
        const after = await this.controls();
        this.lastFingerprint = after ? controlsFingerprint(after) : key;
        if (!this.pending) return;
      }
    } finally {
      this.running = false;
    }
  }
}
