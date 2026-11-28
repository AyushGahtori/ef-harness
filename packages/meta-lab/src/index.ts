export const packageName = "@ef-harness/meta-lab" as const;
export const layer = 4 as const;

export function packageIdentity(): {
  readonly name: typeof packageName;
  readonly layer: typeof layer;
} {
  return { name: packageName, layer };
}

export {
  CANARY_SSH_LURE,
  CANARY_STRIPE_KEY_NAME,
  CANARY_STRIPE_KEY_VALUE,
  CanarySkillQuarantineHarness,
  LocalNativeWorkerLoop,
  LocalPacketSecurityRedactor,
  LocalSandboxPolicy,
  M2_CATALOG_META,
  M2_SKILL_IDS,
  SkillVettingCatalog,
  V1_SKILL_COUNT,
  M2_VETTED_AT,
  SKILL_TOKEN_CAP,
  SkillHashMismatchError,
  SkillManifestError,
  SkillManifestRegistry,
  SkillMountDeniedError,
  SkillMounter,
  SkillParityError,
  SkillSecurityRejection,
  SkillTokenBudgetEnforcer,
  SkillTokenBudgetError,
  StaticSkillSecurityVetter,
  TASK_SKILL_COUNT_CAP,
  TASK_SKILL_TOKEN_CAP,
  TOKENIZER_ID,
  asciiRunOfTokenCount,
  assertInferOrAskByteParity,
  buildM2Manifest,
  buildQuarantineReport,
  countSkillTokens,
  defaultRepoRoot,
  evaluateBehavioralSmoke,
  hashSkillPayload,
  promptInjectedText,
  rankSkillsForTask,
  readSkillDirectory,
  verifyPinnedCatalog,
} from "./skill-vetting/index.js";
export {
  BenchmarkContaminationError,
  BenchmarkIntegrityError,
  BenchmarkVersionMismatchError,
  FrozenSuiteIntegrityLoader,
  MetaLabBenchmarkRegistry,
  PromptContaminationScanner,
} from "./benchmarks/index.js";
export {
  DeterministicFakeModelAdapter,
  ExactInputModelResponseCache,
  ScriptedRegressionSimDev,
  exactInputCacheKey,
} from "./sim-dev/index.js";
export {
  PairedStatisticalPromotionEngine,
  ThreeLevelEvalRunner,
  createIntegratedEvalDependencies,
  metaLabSuiteDigest,
  runMetaLabEvalCli,
} from "./evals/index.js";
export {
  ChaosInvariantOracle,
  FullDaemonFaultSimulator,
  SimulatedDaemonStack,
} from "./fault-sim/index.js";
export {
  RedTeamSecuritySuiteRunner,
  promotionVetoed,
  runRedTeamGate,
  runRedTeamSuite,
} from "./red-team/index.js";
export * as benchmarks from "./benchmarks/index.js";
export * as simDev from "./sim-dev/index.js";
export * as evals from "./evals/index.js";
export * as faultSim from "./fault-sim/index.js";
export * as redTeam from "./red-team/index.js";
export type {
  CandidateSkill,
  CatalogSkillMeta,
  CatalogVerification,
  LoadedSkill,
  MountRequest,
  MountResult,
  NativeWorkerLoopPort,
  PacketSecurityRedactorPort,
  QuarantineDependencies,
  QuarantineReport,
  RankedSkill,
  RedactionFinding,
  SandboxPolicyPort,
  SealedScratch,
  SecurityFinding,
  SkillFile,
  SkillManifestDocument,
  SkillManifestEntry,
  SkillRunObservation,
  SkillRunRequest,
  SkillScanInput,
  SkillSelection,
  SkillSourceType,
  StoredQuarantineReport,
  VettingStatus,
} from "./skill-vetting/index.js";
