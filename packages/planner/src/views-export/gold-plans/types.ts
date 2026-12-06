import type { MasterPlan } from "../../master-plan/types.js";

export interface GoldColumn {
  readonly name: string;
  readonly type: string;
  readonly nullable: boolean;
}

export interface GoldEntity {
  readonly id: string;
  readonly table: string;
  readonly owner: string;
  readonly columns: readonly GoldColumn[];
  readonly relations: readonly { readonly target: string; readonly kind: string }[];
}

export interface GoldContract {
  readonly id: string;
  readonly producer: string;
  readonly consumers: readonly string[];
  readonly schema: string;
  readonly route: string;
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
  /** Waves, Phase 0 recipes and the completion wave. Without it waves fall back to one wave. */
  readonly masterPlan?: MasterPlan;
}
