export { canonicalJson, sha256 } from "./canonical.js";
export { deterministicFeaturePlan, deterministicOracle, deterministicOracleRepair } from "./deterministic-model.js";
export { FeaturePlanError, isFeaturePlanError } from "./errors.js";
export { FakeModelAdapter } from "./fake-model-adapter.js";
export { FeaturePlanningSession } from "./feature-plan-session.js";
export type { CompilePermit, ReplanInput, SessionInput } from "./feature-plan-session.js";
export { HiddenCheckPoolStore, sealedPathIsOutsideWorktree } from "./hidden-check-pool-store.js";
export type { ExportIntent } from "./hidden-check-pool-store.js";
export { IndependentOracleAuthorSealer, assertDiversePools, assertRubrics } from "./independent-oracle-author-sealer.js";
export type { AuthoredOracles, SealAuthorInput } from "./independent-oracle-author-sealer.js";
export { JitFeaturePlanner } from "./jit-feature-planner.js";
export type { PlannerRun, ReplanRun } from "./jit-feature-planner.js";
export { featureJourneyTestPath, renderFeatureJourneyScript, splitModuleExport } from "./journey-script.js";
export { parseJourneySteps, type JourneyStep } from "./journey-steps.js";
export { localDay, relativeDates, resolveDates } from "./journey-dates.js";
export {
  ACCOUNT_ROUTE, impossibleSteps,
  acceptanceProof,
  journeyGaps,
  requiredBehaviours,
  strengthenJourney,
  type Behaviour,
  type CoverageRequirement,
  type JourneyGap,
} from "./journey-coverage.js";
export { materialize } from "./materialize.js";
export { selectOracleAuthor, selectPlannerModel } from "./model-family.js";
export type { OracleSelection } from "./model-family.js";
export { assertOracleInputClean, buildArchitectureContextView, buildOracleAuthorInput, buildPlannerModelInput } from "./model-input.js";
export type { ArchitectureContextView, PlannerModelInput } from "./model-input.js";
export { fieldBindIssue } from "./field-bind.js";
export type { BoundCheck } from "./field-bind.js";
export { lintHeldBack, lintOracleCase, isLoopback, isTautology } from "./oracle-lint.js";
export type { LintIssue } from "./oracle-lint.js";
export { MemoryDiagnosticLog } from "./ports.js";
export type {
  DiagnosticLog,
  FeatureArchitectureConsistency,
  KnowledgeGraphRepoPort,
  NameRegistryRepoPort,
  PlanContext,
} from "./ports.js";
export { RelationsToEdgesNormalizer, collectEdges, stripRelationFields } from "./relations-to-edges-normalizer.js";
export { FeaturePlannerV1Schema, OracleAuthorV1Schema } from "./schema.js";
export { assertDisjointWriteScopes, assertTaskBounds, routeMatches, scopesOverlap } from "./scope.js";
export { FeaturePlanDatabase, RELATIONS_IN_FIELDS_SQL } from "./state-db.js";
export type { StoredHiddenCheck, StoredNode } from "./state-db.js";
export { TOUCH_TAGS, isTouchTag } from "./touches.js";
export type { TouchTag } from "./touches.js";
export {
  FEATURE_INTEGRATION_SLOT,
  FEATURE_PLANNER_SCHEMA,
  MAX_LEAF_FILES,
  MIN_LEAF_FILES,
  MIN_ORACLE_CASES,
  ORACLE_AUTHOR_SCHEMA,
  MAX_BEHAVIORS,
  MIN_BEHAVIORS,
  RELATION_KEYS,
} from "./types.js";
export type {
  ArchitectureContext,
  RequiredRouteFile,
  ScreenInput,
  CheckKind,
  ContractInput,
  ContractStatusInput,
  EndpointInput,
  UpstreamExportInput,
  Diversity,
  EdgeType,
  EntityInput,
  FeaturePlanDocument,
  HeldBackCase,
  ModelAssignment,
  ModelFamily,
  ModelRoster,
  OracleAuthorDocument,
  OracleIndependence,
  PlannedCheck,
  PlannedTask,
  PlannerOracleModel,
  RequirementInput,
  SealReceipt,
  TaskType,
  VisibleExample,
  WorkerBrief,
} from "./types.js";
export { validateFeaturePlan, taskHasRunnableCheck } from "./validate-plan.js";
export { compileWorkerBrief } from "./worker-brief.js";
export {
  expandRequirementIds,
  RequirementGroupRegistry,
  stampRequirementGroups,
  focusRequirements,
  alsoCoveredLine,
  alsoInFeatureLine,
  withoutGroupIds,
} from "./requirement-groups.js";
export type { RequirementGroupMember, RequirementGroupRecord } from "./requirement-groups.js";
export { isSharedRegistryFile } from "./types.js";
export { addTaskTests, TASK_TEST_FILE, TEST_RUNNER, testFileOf, writesLogic } from "./task-tests.js";
export type { EntityColumnInput, WiringNeed } from "./types.js";
