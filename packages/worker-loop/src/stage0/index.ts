export {
  SIDECAR_DIR,
  SIDECAR_SCHEMA_VERSION,
  SidecarValidationError,
  parseTaskExportSidecar,
  readTaskExportSidecars,
  sidecarPathFor,
} from "./sidecar.js";
export type {
  LoadedSidecar,
  SidecarBarrelExport,
  SidecarDependencyRequest,
  SidecarDependencyScope,
  SidecarRegistration,
  TaskExportSidecar,
} from "./sidecar.js";
export { BUILTIN_RADAR_RULE_PACK, stage0GlobToRegExp, radarFingerprint, scanRedFlagRadar } from "./radar.js";
export type { RadarCategory, RadarFile, RadarHit, RadarRule, RadarScanOptions, RadarSeverity } from "./radar.js";
export { bareImportPackage, findUndeclaredImports, importsOf } from "./seam-checks.js";
export type { UndeclaredImport } from "./seam-checks.js";
export { listDirtyEntries, pruneSupersededBranches } from "./hygiene.js";
export type { DirtyEntry, PruneOptions, PrunedBranch } from "./hygiene.js";
export { renderShiftLeftFeedback, runShiftLeftGate } from "./shift-left-gate.js";
export type {
  ShiftLeftFinding,
  ShiftLeftFindingCode,
  ShiftLeftGateInput,
  ShiftLeftGateResult,
} from "./shift-left-gate.js";
