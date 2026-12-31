export { DEPENDENCY_SECTIONS, formatLike, mergePackageManifests } from "./manifest-merge.js";
export { resolveManifestConflicts } from "./manifest-tree.js";
export type { ManifestMergeResult } from "./manifest-merge.js";
export {
  BARREL_REGION_END,
  BARREL_REGION_START,
  REGISTRY_DIR,
  RUNTIME_ASSETS_FILE,
  barrelPathFor,
  manifestPathFor,
  stripGeneratedRegion,
  synthesizeSharedFiles,
  writeSynthesizedFiles,
} from "./shared-file-synthesizer.js";
export type {
  SynthesisConflict,
  SynthesisConflictKind,
  SynthesisResult,
  SynthesizedFile,
} from "./shared-file-synthesizer.js";
export { classifyTier0, readWorktreeTexts, repairKernelOwnedConflicts } from "./tier0.js";
export type { ConflictRepairResult, Tier0Mode, Tier0Receipt, Tier0RejectionReason } from "./tier0.js";
export {
  DEFAULT_CONTRACT_GLOBS,
  MAX_UNLANDED_WAVE_BRANCHES,
  auditWaveShape,
  microWaveDecision,
  planMicroWaves,
  sizingTierFor,
} from "./wave-policy.js";
export type {
  FreezeProposal,
  MicroWaveDecision,
  PlannedTaskShape,
  SizingTier,
  WaveShapeFinding,
  WaveShapeFindingKind,
  WaveShapeReport,
} from "./wave-policy.js";
