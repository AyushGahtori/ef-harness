export type BenchmarkProjectKind = "web_saas" | "api_service" | "cli_tool";

export interface BenchmarkRequirement {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly ruleId?: string;
}

export interface BenchmarkFeature {
  readonly id: string;
  readonly title: string;
  readonly requirements: readonly BenchmarkRequirement[];
  /** Journey steps authored by EF's feature-planner@1. */
  readonly journey?: readonly Record<string, unknown>[];
}

export interface BenchmarkTask {
  readonly id: string;
  readonly featureId: string;
  readonly title: string;
  readonly writeScope: readonly string[];
  readonly touches: readonly string[];
  readonly exports: readonly string[];
  readonly requirementIds: readonly string[];
  readonly dependsOn?: readonly string[];
  readonly taskType?: "leaf" | "feature_integration";
}

export interface BenchmarkCheck {
  readonly id: string;
  readonly featureId: string;
  readonly requirementIds: readonly string[];
  readonly visibility: "visible" | "held_back";
  readonly kind: "unit" | "api" | "ui";
  readonly entryPoint: string;
  readonly exportName?: string;
  readonly input: string;
  readonly expected: string;
  readonly assertion: string;
  readonly gate?: "feature_journey";
  readonly diversity?: "happy" | "boundary" | "negative" | "adversarial";
  readonly ruleId?: string;
  readonly journeySteps?: readonly Record<string, unknown>[];
}

export interface BenchmarkApp {
  readonly id: string;
  readonly name: string;
  readonly projectKind: BenchmarkProjectKind;
  readonly description: string;
  /** Packages linked from the monorepo .pnpm store into temp checkout node_modules (offline, never committed). */
  readonly deps: readonly string[];
  /** Files on base commit before worker tasks run. */
  readonly baseFiles: Readonly<Record<string, string>>;
  /** Complete working app files written by the planned tasks. */
  readonly files: Readonly<Record<string, string>>;
  readonly features: readonly BenchmarkFeature[];
  readonly tasks: readonly BenchmarkTask[];
  readonly checks: readonly BenchmarkCheck[];
}

export type FaultCategory =
  | "dead-control"
  | "persistence-lost"
  | "wrong-calculation"
  | "missing-route"
  | "runtime-import-fail"
  | "empty-input-crash"
  | "off-by-one"
  | "swallowed-error"
  | "auth-bypass"
  | "cross-user-leak"
  | "hardcoded-sample-data"
  | "todo-stub"
  | "always-pass-test"
  | "special-cased-input"
  | "blank-page"
  | "server-starts-then-dies"
  | "merge-breakage"
  | "security-or-validation"
  | "cli-contract-broken";

export interface VariantPatch {
  /** Override or delete (null) files relative to the base working app. */
  readonly files?: Readonly<Record<string, string | null>>;
  /** Replace or append checks if the fault is in tests/checks. */
  readonly replaceChecks?: readonly BenchmarkCheck[];
  /** Replace task definitions if needed (e.g., touches or writeScope). */
  readonly replaceTasks?: readonly BenchmarkTask[];
  /** Simulate two features that pass in isolation but break when merged onto harness/integration. */
  readonly mergeScenario?: {
    readonly earlierFeatureId: string;
    readonly laterFeatureId: string;
    readonly earlierFiles: Readonly<Record<string, string>>;
    readonly laterFiles: Readonly<Record<string, string>>;
  };
}

export interface BenchmarkVariant {
  readonly id: string;
  readonly appId: string;
  readonly split: "dev" | "held_back" | "harmless" | "new_broken" | "new_harmless" | "outcome_broken" | "outcome_harmless";
  readonly category: FaultCategory | "harmless";
  readonly title: string;
  readonly userImpact: string;
  readonly patch: (app: BenchmarkApp) => VariantPatch;
}

export interface StageVerdict {
  readonly stage:
    | "task_static_audit"
    | "task_red_before_green"
    | "task_clean_verify"
    | "merge_regression_gate"
    | "final_layer_a"
    | "final_layer_b"
    | "final_journeys"
    | "final_static_rules";
  readonly ran: boolean;
  readonly passed: boolean;
  readonly skippedReason?: string;
  readonly messages: readonly string[];
  readonly durationMs: number;
}

export interface VariantRunRecord {
  readonly id: string;
  readonly appId: string;
  readonly split: "base" | "dev" | "held_back" | "harmless" | "new_broken" | "new_harmless" | "outcome_broken" | "outcome_harmless";
  readonly category: FaultCategory | "base" | "harmless";
  readonly title: string;
  readonly caught: boolean;
  readonly caughtBy: readonly string[];
  readonly message: string;
  readonly helpfulForRepair: boolean;
  readonly durationMs: number;
  readonly userFacingTitle: string;
  readonly userFacingAuditLine: string;
  readonly notTestedFeatures: number;
  readonly contractOnlyTasks: number;
  readonly stages: readonly StageVerdict[];
}
