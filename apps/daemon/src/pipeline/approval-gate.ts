import type { ProjectStateDb } from "@ef-harness/db";
import {
  FirstBuildApprovalGate,
  type FirstBuildDecision,
} from "@ef-harness/planner";

const META_APPROVAL_STATE = "first_build_approval_gate";
const META_FIRST_BUILD_COMPLETED = "first_build_completed";

export interface PersistedApprovalState {
  readonly isFirstBuild: boolean;
  readonly approved: boolean;
  readonly approvedAt: number | null;
  readonly planId: string | null;
  readonly planEpoch: number | null;
  readonly preset: string | null;
  readonly taskCount: number;
  readonly estimatedCostMicroUsd: string;
  readonly decision: FirstBuildDecision;
}

export interface PreparePreviewInput {
  readonly planId: string;
  readonly planEpoch: number;
  readonly taskCount: number;
  readonly estimatedCostMicroUsd: bigint;
  readonly preset?: string;
}

export interface ApproveStartInput {
  readonly planId?: string;
  readonly planEpoch?: number;
  readonly preset?: string;
  readonly explicitStartBuildClick: boolean;
}

/**
 * Persists `FirstBuildApprovalGate` state in `state.db` (`meta`) and enforces
 * that a project's first build never starts until explicit `plan.approveStart`.
 */
export class ApprovalGateStore {
  private readonly gate = new FirstBuildApprovalGate();
  private readonly now: () => number;

  constructor(
    private readonly stateDb: ProjectStateDb,
    now: () => number = () => Date.now(),
  ) {
    this.now = now;
  }

  readState(): PersistedApprovalState {
    const raw = this.stateDb.getMeta(META_APPROVAL_STATE);
    const isFirstBuild = this.stateDb.getMeta(META_FIRST_BUILD_COMPLETED) !== "true";
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<PersistedApprovalState>;
        const taskCount = typeof parsed.taskCount === "number" ? parsed.taskCount : 0;
        const costStr = typeof parsed.estimatedCostMicroUsd === "string" ? parsed.estimatedCostMicroUsd : "0";
        const approved = parsed.approved === true;
        const decision = this.gate.assess({
          isFirstBuild: typeof parsed.isFirstBuild === "boolean" ? parsed.isFirstBuild : isFirstBuild,
          explicitStartBuildClick: approved,
          estimatedCostMicroUsd: parseBigInt(costStr),
          taskCount,
        });
        return {
          isFirstBuild: typeof parsed.isFirstBuild === "boolean" ? parsed.isFirstBuild : isFirstBuild,
          approved,
          approvedAt: typeof parsed.approvedAt === "number" ? parsed.approvedAt : null,
          planId: typeof parsed.planId === "string" ? parsed.planId : null,
          planEpoch: typeof parsed.planEpoch === "number" ? parsed.planEpoch : null,
          preset: typeof parsed.preset === "string" ? parsed.preset : null,
          taskCount,
          estimatedCostMicroUsd: costStr,
          decision: parsed.decision ?? decision,
        };
      } catch {
        // Fall through to clean default assessment when meta is malformed.
      }
    }
    const decision = this.gate.assess({
      isFirstBuild,
      explicitStartBuildClick: false,
      estimatedCostMicroUsd: 0n,
      taskCount: 0,
    });
    return {
      isFirstBuild,
      approved: false,
      approvedAt: null,
      planId: null,
      planEpoch: null,
      preset: null,
      taskCount: 0,
      estimatedCostMicroUsd: "0",
      decision,
    };
  }

  prepareForPreview(input: PreparePreviewInput): PersistedApprovalState {
    const existing = this.readState();
    const isFirstBuild = this.stateDb.getMeta(META_FIRST_BUILD_COMPLETED) !== "true";
    const sameApprovedPlan =
      existing.approved &&
      existing.planId === input.planId &&
      existing.planEpoch === input.planEpoch;

    const decision = this.gate.assess({
      isFirstBuild,
      explicitStartBuildClick: sameApprovedPlan,
      estimatedCostMicroUsd: input.estimatedCostMicroUsd,
      taskCount: input.taskCount,
    });

    const next: PersistedApprovalState = {
      isFirstBuild,
      approved: sameApprovedPlan,
      approvedAt: sameApprovedPlan ? existing.approvedAt : null,
      planId: input.planId,
      planEpoch: input.planEpoch,
      preset: input.preset ?? existing.preset ?? "Balanced",
      taskCount: input.taskCount,
      estimatedCostMicroUsd: input.estimatedCostMicroUsd.toString(),
      decision,
    };
    this.writeState(next);
    return next;
  }

  approveStart(input: ApproveStartInput): PersistedApprovalState {
    const current = this.readState();
    const estimatedCostMicroUsd = parseBigInt(current.estimatedCostMicroUsd);
    const decision = this.gate.assess({
      isFirstBuild: current.isFirstBuild,
      explicitStartBuildClick: input.explicitStartBuildClick,
      estimatedCostMicroUsd,
      taskCount: current.taskCount,
    });

    const approved = input.explicitStartBuildClick && (current.isFirstBuild ? decision.mayProceed : true);
    const next: PersistedApprovalState = {
      isFirstBuild: current.isFirstBuild,
      approved,
      approvedAt: approved ? this.now() : null,
      planId: input.planId ?? current.planId,
      planEpoch: input.planEpoch ?? current.planEpoch,
      preset: input.preset ?? current.preset ?? "Balanced",
      taskCount: current.taskCount,
      estimatedCostMicroUsd: current.estimatedCostMicroUsd,
      decision,
    };
    this.writeState(next);
    return next;
  }

  canStartBuild(): {
    readonly allowed: boolean;
    readonly reason: string;
    readonly state: PersistedApprovalState;
  } {
    const state = this.readState();
    if (state.isFirstBuild && !state.approved) {
      return {
        allowed: false,
        reason: state.decision.message,
        state,
      };
    }
    return {
      allowed: true,
      reason: "approved",
      state,
    };
  }

  markFirstBuildCompleted(): void {
    this.stateDb.setMeta(META_FIRST_BUILD_COMPLETED, "true");
  }

  private writeState(state: PersistedApprovalState): void {
    this.stateDb.setMeta(META_APPROVAL_STATE, JSON.stringify(state));
  }
}

function parseBigInt(raw: string): bigint {
  try {
    return BigInt(raw);
  } catch {
    // A cost that is not an integer string counts as zero; the gate still checks the task count.
    return 0n;
  }
}
