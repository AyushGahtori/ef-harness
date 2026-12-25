import type { ProductPlanRecord } from "../../product-plan/types.js";
import type { MasterPlan } from "../../master-plan/types.js";
import type { TaskDetail } from "../../task-author/schema.js";

export interface GoldColumn {
  readonly name: string;
  readonly type: string;
  readonly nullable: boolean;
  readonly unique?: boolean;
  readonly default?: string;
  readonly enum?: readonly string[];
  readonly max_length?: number;
  readonly references?: { readonly table: string; readonly column: string; readonly onDelete?: string };
}

export interface GoldStateMachine {
  readonly column: string;
  readonly states: readonly string[];
  readonly transitions: readonly { readonly from: string; readonly to: string; readonly trigger: string; readonly guard?: string }[];
}

export interface GoldFlow {
  readonly id: string;
  readonly title: string;
  readonly steps: readonly { readonly actor: string; readonly action: string; readonly contract?: string; readonly entity?: string }[];
  readonly failureModes: readonly string[];
}

export interface GoldEntity {
  readonly id: string;
  readonly table: string;
  readonly owner: string;
  readonly columns: readonly GoldColumn[];
  readonly relations: readonly { readonly target: string; readonly kind: string }[];
  readonly appendOnly?: boolean;
  readonly indexes?: readonly { readonly columns: readonly string[]; readonly unique?: boolean }[];
  readonly uniqueTogether?: readonly (readonly string[])[];
  readonly stateMachine?: GoldStateMachine;
}

export interface GoldContract {
  readonly id: string;
  readonly producer: string;
  readonly consumers: readonly string[];
  /** The pages that call the route, from the screens and tasks; absent for a plan without screens. */
  readonly calledBy?: readonly string[];
  readonly schema: string;
  readonly route: string;
  readonly method?: string;
  readonly requestType?: string;
  readonly responseType?: string;
  readonly statuses?: readonly { readonly code: number; readonly errorCode?: string; readonly when: string }[];
}

export interface GoldCheck {
  readonly id: string;
  readonly kind: string;
  readonly entryPoint: string;
  readonly exportName: string;
  readonly input: string;
  readonly expected: string;
  readonly assertion: string;
}

export type GoldTaskType = "leaf" | "wiring" | "feature_integration" | "phase0" | "completion";

export interface GoldDependency {
  readonly id: string;
  /** The `Task NNN` number once assigned; null when the symbolic id matches no task. */
  readonly number: number | null;
}

export interface GoldTask {
  readonly id: string;
  readonly title: string;
  readonly featureId: string;
  readonly level: string;
  readonly writeScope: readonly string[];
  readonly dependsOn: readonly string[];
  readonly goal: string;
  readonly checks: readonly GoldCheck[];
  readonly wave: number;
  readonly type?: GoldTaskType;
  /** Phase 0 recipe steps and expected outputs; empty for feature tasks. */
  readonly steps?: readonly string[];
  readonly expectedOutputs?: readonly string[];
  /** Assigned after sorting; every dependency number is lower than this one. */
  readonly number?: number;
  readonly deps?: readonly GoldDependency[];
  /** From the feature plan; empty for Phase 0 and the completion task. */
  readonly files?: readonly string[];
  readonly behaviors?: readonly string[];
  readonly contractIds?: readonly string[];
  readonly entityIds?: readonly string[];
  readonly requirementIds?: readonly string[];
  /** What the task says it delivers. */
  readonly delivers?: readonly string[];
  /** What was changed about the task after it was planned, said to the person. */
  readonly reviewNote?: string;
  readonly touches?: readonly string[];
  readonly exports?: readonly string[];
  /** The six authored sections. Stored in `task.fields.detail`, or derived offline by the renderer. */
  readonly detail?: TaskDetail;
}

export interface GoldPlanInput {
  readonly nodes: readonly {
    readonly id: string;
    readonly kind: string;
    readonly title: string;
    readonly text: string;
    readonly status: string;
    readonly fields: Record<string, unknown>;
  }[];
  readonly draft: unknown;
  readonly featurePlans: readonly unknown[];
  readonly tasks: readonly {
    readonly id: string;
    readonly title: string;
    readonly level: string;
    readonly writeScope: readonly string[];
    readonly featureId: string;
    readonly band: string;
    readonly dependsOn: readonly string[];
  }[];
  readonly traceabilityPassed?: boolean;
  /**
   * Set for an existing repository, which EF's test runner is not put into: its own test command, or null when it has
   * none. Absent for a new project.
   */
  readonly testCommand?: string | null;
  /** The product plan, written as PRODUCT.md and linked from the plan files. */
  readonly product?: ProductPlanRecord;
  /** Waves, Phase 0 recipes and the completion wave. Without it waves fall back to one wave. */
  readonly masterPlan?: MasterPlan;
  /**
   * Leaf groups for the task author. Member ids and EARS sentences. The daemon passes
   * `requirementGroupsForAuthor()` from planning-leaf-tasks. Saved feature plans may carry the same field.
   */
  readonly requirementGroups?: readonly {
    readonly featureId: string;
    readonly groupId: string;
    readonly members: readonly {
      readonly id: string;
      readonly text: string;
      readonly entityId?: string | null;
      readonly touches?: readonly string[];
      readonly files?: readonly string[];
      readonly title?: string;
    }[];
  }[];
}
