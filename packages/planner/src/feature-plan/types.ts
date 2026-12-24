import type { JourneyStep } from "./journey-steps.js";
import type { DescribedResponse, WorkerTier } from "@ef-harness/shared-contracts";

import type { TouchTag } from "./touches.js";

export const FEATURE_PLANNER_SCHEMA = "feature-planner@1" as const;
export const ORACLE_AUTHOR_SCHEMA = "oracle-author@1" as const;
export const FEATURE_INTEGRATION_SLOT = "096" as const;
export const MIN_LEAF_FILES = 1;
export const MAX_LEAF_FILES = 5;
export const MIN_ORACLE_CASES = 3;
export const MIN_BEHAVIORS = 1;
export const MAX_BEHAVIORS = 6;

export const RELATION_KEYS = [
  "implements",
  "verifies",
  "depends_on",
  "touches_entity",
  "belongs_to",
  "consumes_contract",
  "consumes",
] as const;

export type RelationKey = (typeof RELATION_KEYS)[number];

export const EDGE_TYPES = [
  "implements",
  "verifies",
  "depends_on",
  "touches_entity",
  "belongs_to",
  "consumes_contract",
] as const;

export type EdgeType = (typeof EDGE_TYPES)[number];

export type CheckKind = "api" | "ui" | "unit";
export type Diversity = "happy" | "boundary" | "negative" | "adversarial";
export type TaskLevel = WorkerTier;
export type TaskType = "leaf" | "wiring" | "feature_integration";
export type OracleIndependence = "cross_family" | "same_family_only";
export type RequirementNodeKind = "spec_item" | "edge_case" | "rule";

export interface ModelTierAssignment {
  readonly id: string;
  readonly tier: "senior" | "mid" | "cheap";
}

export interface ModelFamily {
  readonly id: string;
  readonly models: readonly ModelTierAssignment[];
}

export interface ModelRoster {
  readonly families: readonly ModelFamily[];
}

export interface ModelAssignment {
  readonly family: string;
  readonly model: string;
}

export interface RequirementInput {
  readonly id: string;
  readonly title: string;
  readonly ears: string;
  readonly oracleSketch: string;
  readonly touches: readonly TouchTag[];
  readonly trivial: boolean;
  readonly nodeKind: RequirementNodeKind;
  readonly kind: CheckKind;
  readonly entryPoint: string;
  readonly files: readonly string[];
  readonly contractId: string | null;
  readonly entityId: string | null;
  readonly ruleId: string | null;
}

export interface ContractInput {
  readonly id: string;
  readonly title: string;
  readonly entryPoint: string;
  readonly schemaName: string;
  readonly route: string;
  readonly schemaText?: string;
  readonly consumers?: readonly string[];
  readonly method?: string;
  /** TypeScript text of the success body; assertions may only read fields named here (Q04). */
  readonly responseType?: string;
  readonly requestType?: string;
  readonly statuses?: readonly ContractStatusInput[];
  readonly response?: DescribedResponse;
  readonly queryFields?: readonly string[];
  readonly bodyFields?: readonly string[];
  readonly errorResponse?: DescribedResponse;
}

export interface ContractStatusInput {
  readonly code: number;
  readonly errorCode?: string;
  readonly when: string;
}

/** A page or HTTP route this feature must write, filled by the daemon for Next.js. Absent or empty for other stacks. */
export interface RequiredRouteFile {
  readonly kind: "page_route" | "http_route";
  readonly route: string;
  readonly file: string;
}

/** An endpoint a feature owns or consumes. Checks of kind `api` may only call these. */
export interface EndpointInput {
  readonly method?: string;
  readonly route: string;
  readonly contractId?: string;
  readonly responseType?: string;
  readonly statuses?: readonly ContractStatusInput[];
}

export interface UpstreamExportInput {
  readonly feature: string;
  readonly exports: readonly string[];
}

export interface ScreenInput {
  readonly route: string;
  readonly purpose: string;
  readonly calls: readonly string[];
}

/** What the feature planner is told about the architecture (Q04). Every part is optional. */
export interface ArchitectureContext {
  readonly stack?: readonly { readonly name: string; readonly version?: string; readonly boundary?: string }[];
  /** The one directory this feature may write under, for example `src/features/deck`. */
  readonly featureRoot?: string;
  readonly conventions?: readonly string[];
  readonly errorEnvelope?: string;
  readonly ownedEndpoints?: readonly EndpointInput[];
  readonly consumedEndpoints?: readonly EndpointInput[];
  /** Route files the plan must write. Empty or absent means none (non-Next stacks). */
  readonly requiredRouteFiles?: readonly RequiredRouteFile[];
  /** The pages a person sees that this feature must build, with what each is for and the endpoints it calls. */
  readonly screens?: readonly ScreenInput[];
  readonly upstreamExports?: readonly UpstreamExportInput[];
  readonly adrs?: readonly { readonly id: string; readonly title: string }[];
  /** The app was built before, so Phase 0 does not run again: this feature adds the tables and columns it needs itself. */
  readonly databaseExists?: true;
  /** This feature's part of the product plan. */
  readonly product?: import("../product-plan/requirements.js").FeatureProductView;
}

export interface EntityColumnInput {
  readonly name: string;
  readonly type: string;
  readonly nullable: boolean;
  readonly unique?: boolean;
  readonly default?: string;
  readonly enum?: readonly string[];
  readonly references?: { readonly table: string; readonly column?: string; readonly on_delete?: string };
  readonly max_length?: number;
}

export interface EntityInput {
  readonly id: string;
  readonly title: string;
  readonly touches: readonly TouchTag[];
  readonly table?: string;
  readonly columns?: readonly EntityColumnInput[];
  readonly relations?: readonly unknown[];
}

export interface CheckExample {
  readonly input: string;
  readonly expected: string;
  readonly assertion: string;
}

export interface PlannedCheck {
  readonly id: string;
  readonly kind: CheckKind;
  readonly requirementIds: readonly string[];
  readonly visibility: "visible";
  readonly entryPoint: string;
  /** Named export. `path/file.ts#name` is accepted and stored here. */
  readonly exportName?: string;
  readonly example: CheckExample;
}

/**
 * Something a finished feature needs from a file every feature shares (the menu, the route list, the providers). A task
 * never edits those files itself: it says what it needs, and one wiring step adds it after the features are merged.
 */
export interface WiringNeed {
  readonly kind: "route" | "nav" | "export" | "provider";
  /** The page address for `route` and `nav`; the module that exports `symbol` otherwise. */
  readonly path: string;
  /** The name to register: a component or function. May be empty for `nav`. */
  readonly symbol: string;
}

/** Root files that several features register themselves in. */
const SHARED_REGISTRY = /^(?:src\/)?(?:app\/|components\/)?(?:layout|nav|navbar|routes|router|app|main|providers)\.(?:tsx|ts|jsx|js)$/i;
export const isSharedRegistryFile = (file: string): boolean => SHARED_REGISTRY.test(file.replaceAll("\\", "/").replace(/^\.\//, ""));

export interface PlannedTask {
  /** Absent when the task needs nothing from a shared file. */
  readonly wiringNeeds?: readonly WiringNeed[];
  readonly id: string;
  readonly goal: string;
  readonly writeScope: readonly string[];
  readonly files: readonly string[];
  readonly touches: readonly TouchTag[];
  readonly requirementIds: readonly string[];
  /** The capabilities, rules and other product plan items this task delivers. Absent in older plans. */
  readonly delivers?: readonly string[];
  readonly dependsOn: readonly string[];
  readonly level: TaskLevel;
  /** One to six verifiable behaviors. Older cached plans carry exactly one. */
  readonly behaviors: readonly string[];
  readonly taskType: TaskType;
  readonly integrationSlot: typeof FEATURE_INTEGRATION_SLOT | null;
  readonly contractIds: readonly string[];
  readonly entityIds: readonly string[];
  /** Names this task makes public to later tasks. Absent on plans cached before Q04. */
  readonly exports?: readonly string[];
  /** Exports of other features this task uses. Absent on plans cached before Q04. */
  readonly consumes?: readonly { readonly feature: string; readonly export: string }[];
  readonly checks: readonly PlannedCheck[];
}

export interface FeaturePlanDocument {
  readonly schema: typeof FEATURE_PLANNER_SCHEMA;
  readonly featureId: string;
  readonly tasks: readonly PlannedTask[];
  readonly integration: PlannedTask;
  readonly journeyCheck: PlannedCheck;
  /** The steps a person takes to use this feature; absent when the plan has none. */
  readonly journey?: readonly JourneyStep[];
  /**
   * Leaf groups expanded for the task author. Absent on plans saved before this field.
   * Task `requirementIds` stay as group ids.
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
  /** The acceptance cases the journey says it shows, as "CAP-id#2". */
  readonly proves?: readonly string[];
}

export interface HeldBackCase {
  readonly checkId: string;
  readonly requirementIds: readonly string[];
  readonly input: string;
  readonly expected: string;
  readonly ruleId: string | null;
  readonly diversity: Diversity;
  readonly kind: CheckKind;
  readonly entryPoint: string;
  /** Named export. `path/file.ts#name` is accepted and stored here. */
  readonly exportName?: string;
  readonly assertion: string;
}

export interface OracleRubric {
  readonly checkId: string;
  readonly criteria: string;
  readonly threshold: string;
}

export interface OracleAuthorDocument {
  readonly schema: typeof ORACLE_AUTHOR_SCHEMA;
  readonly heldBack: readonly HeldBackCase[];
  readonly rubrics: readonly OracleRubric[];
}

export interface VisibleExample {
  readonly requirementId: string;
  readonly kind: CheckKind;
  readonly entryPoint: string;
  readonly input: string;
  readonly expected: string;
  readonly assertion: string;
}

export interface RelationSource {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly text: string;
  readonly featureId: string | null;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface StoredEdge {
  readonly src: string;
  readonly type: EdgeType;
  readonly dst: string;
}

export interface DiagnosticEntry {
  readonly code: string;
  readonly message: string;
}

export interface SealReceipt {
  readonly featureId: string;
  readonly sealedAt: number;
  readonly sealedBeforeCompile: true;
  readonly oracleIndependence: OracleIndependence;
  readonly selectedFamily: string;
  readonly selectedModel: string;
  readonly buildWorkerFamily: string;
  readonly warnings: readonly DiagnosticEntry[];
  readonly repairAttempts: number;
  readonly checkIds: readonly string[];
  readonly caseCount: number;
}

export interface WorkerBrief {
  readonly schema: "task-packet@1";
  readonly task: string;
  readonly goal: string;
  readonly write_scope: readonly string[];
  readonly must: readonly { readonly id: string; readonly text: string }[];
  readonly checks_visible: readonly string[];
  readonly checks_visible_examples: readonly {
    readonly id: string;
    readonly entry_point: string;
    readonly input: string;
    readonly expected: string;
    readonly assertion: string;
  }[];
  readonly checks_hidden_count: number;
  /** Present when this task was shown only some of a leaf group's requirements. */
  readonly other_requirements?: string;
}

export interface ModelRepair {
  readonly attempt: 1;
  readonly reasons: readonly string[];
}

export interface ModelRequest {
  readonly role: typeof FEATURE_PLANNER_SCHEMA | typeof ORACLE_AUTHOR_SCHEMA;
  readonly family: string;
  readonly model: string;
  readonly input: unknown;
  readonly repair: ModelRepair | null;
}

export interface PlannerOracleModel {
  complete(request: ModelRequest): Promise<unknown>;
}
