export {
  absoluteOffsets,
  chunkTurnWithOffsets,
  LONG_TURN_CHUNK_MAX_CHARS,
  LONG_TURN_CHUNK_OVERLAP_CHARS,
  type TurnChunk,
} from "./chunk-turn.js";
export { canonicalJson, localContentHash, requestHash } from "./canonical-json.js";
export {
  assertDecisionFields,
  decisionValueCredit,
  decisionFieldsJson,
  parseDecisionFields,
  toDecisionNodeFields,
  VALUE_LIMIT_TAGS,
  valueSatisfiesLimits,
  type DecisionFields,
  type DecisionNodeFields,
  type DelegationRecord,
} from "./decision-fields.js";
export { DiscoveryDbRepo, type DecisionRecord, type ScopeSnapshot } from "./discovery-db-repo.js";
export {
  FileDraftStore,
  MemoryDraftStore,
  type DiscoveryDraft,
  type DraftStore,
} from "./draft-store.js";
export {
  BasisStatusSeparationError,
  DelegationBoundsError,
  DiscoveryStateError,
  IdempotencyConflictError,
  InvalidRubricMapError,
  UnknownQuestionError,
} from "./errors.js";
export type { KnowledgeGraphRepo, ListTurnsOptions } from "./knowledge-graph-port.js";
export { LocalSqliteKnowledgeGraph } from "./local-sqlite-knowledge-graph.js";
export { claimLegacyTurnsStatement, turnThreadScope } from "./turn-thread-scope.js";
export {
  BRIEF_SENSITIVE_CRITERIA,
  REPLACEABLE_BRIEF_CRITERIA,
  briefCreditGate,
  describePlanningChange,
  evidenceTurnIds,
  isProductBrief,
  isTaskInstruction,
  retireBriefScopedDecisions,
  shouldAskWhichProduct,
  WHICH_PRODUCT_QUESTION,
  type BriefCreditGate,
} from "./brief-detection.js";
export {
  EF_OWN_FOLDER_ENTRIES,
  EXISTING_CODE_CRITERION,
  EXISTING_CODE_DECISION_ID,
  EXISTING_CODE_QUESTION,
  EXISTING_CODE_QUESTION_NO_FILES,
  briefMentionsExistingCode,
  existingCodeQuestion,
  isCrowdedFolder,
  isPlanningResumeText,
  parseExistingCodeAnswer,
  settleExistingCodeAnswer,
  type ExistingCodeAnswerResult,
  type ExistingCodeChoice,
  type ExistingCodeScan,
  TOO_BROAD_LINE,
  type ExistingCodePorts,
  type ExistingCodeState,
} from "./existing-code.js";
export {
  DeterministicOpeningReviewer,
  type OpeningReview,
  type OpeningReviewer,
} from "./opening-review.js";
export {
  OPENING_PROMPTS,
  OPENING_RUBRIC_IDS,
  UNIFIED_TURN_PIPELINE,
  isOpeningRubricId,
  presentOpening,
  type OpeningPresentation,
  type OpeningPrompt,
  type OpeningRubricId,
  type PresentationMode,
} from "./opening-prompts.js";
export {
  OPENING_RUBRIC_MAP_V1,
  OPENING_RUBRIC_MAP_VERSION,
  OpeningRubricMapper,
  defaultOpeningCatalog,
  mappedCriterionIds,
  validateOpeningRubricMap,
  type ActiveCatalog,
  type OpeningRubricMap,
} from "./opening-rubric-map.js";
export { classifyReleaseIntent, type ReleaseIntent } from "./release-intent.js";
export {
  DiscoverySessionManager,
  type DelegationSelectionResult,
  type DiscoveryModelPort,
  type QuestionCard,
  type SendResult,
} from "./session-manager.js";
export { openStateDatabase } from "./sqlite-state.js";
export { validatedDiscoveryModel, type AsyncDiscoveryModelPort } from "./worker-model.js";
export {
  CRITERION_STATUSES,
  SETTLED_BASES,
  isCriterionStatus,
  isSettledBasis,
  type CriterionStatus,
  type SettledBasis,
} from "./vocabularies.js";
export {
  BROWNFIELD_INTENTS,
  CONVENTIONS_POLICIES,
  RESCUE_PROMPTS,
  RESCUE_PROMPT_IDS,
  buildBrownfieldIntentForm,
  isBrownfieldIntent,
  isConventionsPolicy,
  rescuePromptsForIntent,
  resolveConventionsPolicy,
  type BrownfieldIntent,
  type BrownfieldIntentForm,
  type BrownfieldIntentFormInput,
  type ConventionsPolicy,
  type RescuePrompt,
  type RescuePromptId,
} from "./brownfield-intent.js";
export {
  TRIAGE_DISPOSITIONS,
  isTriageDisposition,
  recordTriageDecisions,
  triageDecisionNodeId,
  type RecordedTriageDecision,
  type TriageDisposition,
  type TriageFormEntry,
} from "./brownfield-triage.js";
