export { parseArchitectOutput, countSkeletonWords, wordBudgetViolation } from "./architect-schema.js";
export { DeterministicArchConsistencyGate } from "./consistency-gate.js";
export type { GateReport, HoistedRule } from "./consistency-gate.js";
export { FakeModelAdapter } from "./fake-model-adapter.js";
export { quoteFlowchartLabels, quoteSkeletonDiagrams, verifyMermaidSyntax } from "./mermaid-syntax.js";
export { skeletonDraft } from "./persist-skeleton.js";
export { fatalPrecheck, sharedOwners } from "./precheck.js";
export { SkeletonLockEnforcer } from "./skeleton-lock.js";
export type { LockDecision, SkeletonLockReader, SkeletonMutation } from "./skeleton-lock.js";
export { ArchitectureStore, openArchitectureStore } from "./state-db.js";
export type { ChangeSetDraft, EdgeDraft, GraphEdge, GraphNode, NameRecord, NodeDraft } from "./state-db.js";
export {
  SystemArchitectureSynthesizer,
  advertisedRequirementIds,
  buildRepairInstruction,
  buildSynthesisInput,
  graphContradictionEngine,
} from "./synthesizer.js";
export { applyRepairResponse, unwrapDraft, unwrapReply } from "./repair-response.js";
export { normalizeArchitectDraft } from "./draft-normalize.js";
export type { SynthesizerOptions } from "./synthesizer.js";
export {
  MAX_REPAIR_PASSES,
  PHASE0_FOUNDATION,
  VIOLATION_CODES,
  WORD_BUDGET,
  violation,
} from "./types.js";
export type {
  ArchitectModelPort,
  ArchitectModelRequest,
  ArchitectRequestKind,
  ArchitectureViolation,
  RewriteAuthorization,
  SynthesisInput,
  SynthesisResult,
  SystemSkeleton,
  ViolationCode,
} from "./types.js";
