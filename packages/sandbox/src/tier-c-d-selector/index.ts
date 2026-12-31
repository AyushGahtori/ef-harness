export { planTierCAcls } from "./acl-plan.js";
export type { AclEntryPlan, TierCAclPlan } from "./acl-plan.js";
export { createProcessRunner, spawnCommand } from "./command-runner.js";
export type { CommandOutput, CommandRunner } from "./command-runner.js";
export { buildDiagnosticMatrix, FOREIGN_RUNTIMES } from "./diagnostics.js";
export type { SettingsDiagnosticMatrix, TierDiagnostic } from "./diagnostics.js";
export { isTaskEligibleForTierC } from "./eligibility.js";
export {
  buildTierCEnvironment,
  buildWindowsCommandLine,
  environmentBlockText,
  isDeniedEnvName,
  quoteWindowsArgument,
  scrubContainerEnv,
} from "./environment.js";
export {
  DockerLeastPrivilegeError,
  NetworkPathRejectedError,
  PathTraversalError,
  TaskHeldError,
  TierCHonestyError,
  TierCLaunchError,
  TierENotInV1Error,
  WorktreeNotEmptyError,
  WrappedModeForbiddenOnTierCError,
} from "./errors.js";
export { classifyPathSyntax } from "./paths.js";
export {
  UnimplementedRemoteExecutionProvider,
} from "./remote-execution.js";
export type {
  RemoteExecutionProvider,
  RemoteExecutionRequest,
  RemoteExecutionTarget,
  RemoteGitTransfer,
  RemoteSecretDirective,
  RemoteUsdLedgerEntry,
} from "./remote-execution.js";
export { createHostSandboxSelector } from "./host-selector.js";
export type { HostSandboxSelectorOptions } from "./host-selector.js";
export { SandboxTierSelector, TIER_INSUFFICIENT_OFFERS } from "./selector.js";
export type { ExecutionOutcome, ResolveDecision, SelectorDependencies } from "./selector.js";
export { TierCBroker, warmTierCBroker } from "./tier-c-broker.js";
export type { BrokerResult, TierCBrokerApi } from "./tier-c-broker.js";
export {
  TIER_C_CAPABILITIES,
  TierCRestrictedTokenProvider,
  createSyntheticCapabilitySid,
} from "./tier-c-provider.js";
export {
  assertLeastPrivilegeArgs,
  buildTierDContainerArgs,
  linuxParityShell,
  sanitizeDockerId,
} from "./tier-d-args.js";
export type { TierDRunSpec } from "./tier-d-args.js";
export { TierDContainerProvider } from "./tier-d-provider.js";
export { adviseWslMemory, parseWslConfigMemory, readUserWslConfig, reportWslMemory } from "./tier-d-wsl.js";
export type { HardwareGovernorSink, WslMemoryAdvice } from "./tier-d-wsl.js";
export { SANDBOX_TIER_IDS, TIER_PREFERENCE } from "./types.js";
export type {
  CommandSpec,
  ExecutionMode,
  JobHandle,
  LinuxParityKind,
  ProjectSandboxSettings,
  ProxyAdvisory,
  RuntimeDispatch,
  SandboxInstance,
  SandboxLaunchSpec,
  SandboxTierId,
  SandboxTierProvider,
  TaskCardStamp,
  TaskHold,
  TaskSandboxSpec,
  TierCEligibility,
  TierCapabilityFlags,
  TierProbeResult,
  VerificationReceipt,
  WindowsJobManager,
  WrappedProcessHandle,
} from "./types.js";
export {
  SandboxTierDetector,
  detectSandboxTiers,
  enforcingVerdictOf,
  hostTierAvailabilityProbe,
} from "./startup-detection.js";
export type {
  DetectSandboxTiersInput,
  EnforcingVerdict,
  SandboxTierDetection,
  TierAvailability,
  TierAvailabilityProbe,
  TierOutcome,
  TierVerdictRow,
} from "./startup-detection.js";
