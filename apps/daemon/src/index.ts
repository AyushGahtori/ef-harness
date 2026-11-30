export const packageName = "@ef-harness/daemon" as const;
export const layer = 5 as const;

export function packageIdentity(): {
  readonly name: typeof packageName;
  readonly layer: typeof layer;
} {
  return { name: packageName, layer };
}

export {
  FrameChannelError,
  FrameCodec,
  FrameTooLargeError,
  HarnessDaemon,
  PipeInUseError,
  TASK_PIPELINE,
  buildDetachedHarnessdSpawn,
  createHarnessDaemon,
  defaultPipePath,
  defaultProfileDir,
  generateSessionToken,
  harnessdEntryPath,
  installShutdownSignals,
  optionsFromEnv,
  profileFromLocalAppData,
  readSessionToken,
  resolveDaemonRuntime,
  sanitizeUser,
  spawnDetachedHarnessd,
  startHarnessd,
  timingSafeTokenEqual,
  userPipePath,
  writeSessionToken,
} from "./bootstrap/index.js";
export type {
  DetachedSpawn,
  HarnessdOptions,
  M1View,
  ShutdownReceipt,
} from "./bootstrap/index.js";
export { explainCockpit } from "./cockpit/explain.js";
export type { CockpitExplainResult } from "./cockpit/explain.js";
export { readBoardProjection } from "./cockpit/board-projection.js";
export type { BoardProjection, StateDbBoardRow, ThreePoolCapacitySnapshot } from "./cockpit/board-projection.js";
export { recordHealthMetric } from "./cockpit/telemetry.js";
export { createLivePreviewDaemonRunner } from "./preview/index.js";
export type { CreateLivePreviewOptions } from "./preview/index.js";
export { routeDaemonVisualSteer } from "./preview/visual-steer-service.js";
export type { DaemonVisualSteerRequest, DaemonVisualSteerResult } from "./preview/visual-steer-service.js";

// Pipeline, execution and steering wiring, exported so integration suites can drive the same
// components the daemon runs instead of re-implementing the assembly line in test code.
export { openHarnessDatabases } from "./bootstrap/databases.js";
export type { OpenDatabases } from "./bootstrap/databases.js";
export { globalDatabasePath, logFilePath, sessionTokenPath, stateDatabasePath } from "./bootstrap/paths.js";
export { openCanvasDaemonSession } from "./canvas/session.js";
export type { CanvasDaemonSession } from "./canvas/session.js";
export { saveConnectionKey } from "./connections/usage-and-keys.js";
export type { ConnectionKeyContext, ConnectionKeyParams } from "./connections/usage-and-keys.js";
export { BuildCoordinator } from "./execution/build-coordinator.js";
export type { BuildRunOptions, BuildRunResult } from "./execution/build-coordinator.js";
export { createModelGateway } from "./models/model-gateway.js";
export { providerRoute, startProviderRelay } from "./models/provider-relay.js";
export type { ProviderRelay, ProviderRelayOptions } from "./models/provider-relay.js";
export { createWindowsCompatibleAcpSpawner, createWindowsCompatibleCommandRunner } from "./execution/opencode-windows.js";
export type { ModelGateway } from "./models/model-gateway.js";
export { ApprovalGateStore } from "./pipeline/approval-gate.js";
export type { PersistedApprovalState } from "./pipeline/approval-gate.js";
export { PipelineOrchestrator } from "./pipeline/pipeline-orchestrator.js";
export type { PipelineRunOutcome } from "./pipeline/pipeline-orchestrator.js";
export { ProjectRuntimeManager } from "./project/project-runtime.js";
export type { ActiveProjectRuntime } from "./project/project-runtime.js";
export { SteeringHandler } from "./steering/steering-handler.js";
