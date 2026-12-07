import type {
  AuthorityRank,
  CombinationActorRole,
  CombinationLogEntryKind,
  CombinationRiskRoute,
  CombinationStatus,
  CombinationTaskStatus,
  CombinationTriggerMode,
  CombinationWaveStatus,
  DirtyPatchApplyStatus,
  DirtyPatchCaptureMethod,
  ExecutionOsPlatform,
  FindingCategory,
  FindingSeverity,
  FindingStatus,
  InventoryClassification,
  SizingTier,
} from "./vocabulary.js";

export interface ChangedFileEntry {
  readonly status: string;
  readonly path: string;
}

export interface InventoryUnit {
  readonly id: string;
  readonly runId: string;
  readonly taskNum: string;
  readonly branchName: string;
  readonly commitSha: string;
  readonly shortSha: string;
  readonly commitSubject: string;
  readonly worktreePath: string | null;
  readonly classification: InventoryClassification;
  readonly exclusionReason: string | null;
  readonly changedFiles: readonly ChangedFileEntry[];
  readonly ownedRoots: readonly string[];
  readonly handoffSha256: string | null;
  readonly assignedChunkId: string | null;
  readonly assignedTaskId: string | null;
}

export interface FileSymbolRef {
  readonly path: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly symbol: string;
}

export interface SeamFinding {
  readonly id: string;
  readonly runId: string;
  readonly findingCode: string;
  readonly chunkId: string | null;
  readonly status: FindingStatus;
  readonly severity: FindingSeverity;
  readonly category: FindingCategory;
  readonly radarClass: number | null;
  readonly affectedUnits: readonly string[];
  readonly filesAndSymbols: readonly FileSymbolRef[];
  readonly actualImplementation: string;
  readonly requiredArchitecture: string;
  readonly authorityRankResolved: AuthorityRank | null;
  readonly evidence: string;
  readonly whyDefect: string;
  readonly requiredCorrection: string;
  readonly dependencies: readonly string[];
  readonly verificationRule: string;
  readonly integrationPriority: number;
  readonly resolvedCommitSha: string | null;
  readonly resolvedAt: number | null;
}

export interface CombinationUnitBranchRef {
  readonly taskNum: string;
  readonly branch: string;
  readonly shortSha: string;
  readonly mergeAction: "already_ancestor" | "merge_no_ff";
  readonly dirtyPatchIds: readonly string[];
  readonly ownedRoots: readonly string[];
}

export interface CombinationSeamFixSpec {
  readonly findingId: string;
  readonly summary: string;
  readonly producerSide: string;
  readonly consumerSide: string;
  readonly exactEdit: string;
  readonly proofAssertion: string;
}

export interface CombinationLocalDefectSpec {
  readonly findingId: string;
  readonly location: string;
  readonly exactEdit: string;
}

export interface CombinationTaskSpec {
  readonly id: string;
  readonly waveIndex: number;
  readonly waveLabel: string;
  readonly title: string;
  readonly riskTier: CombinationRiskRoute;
  readonly isMilestoneGate: boolean;
  readonly estimatedTouchesSecurityOrDb: boolean;
  readonly unitBranches: readonly CombinationUnitBranchRef[];
  readonly architectureInvariants: readonly string[];
  readonly landNotes: readonly string[];
  readonly freezeContracts: readonly string[];
  readonly seamFixes: readonly CombinationSeamFixSpec[];
  readonly localDefects: readonly CombinationLocalDefectSpec[];
  readonly sharedFiles: readonly string[];
  readonly lockfilePolicy: "reconcile_once_in_wave" | "no_dep_edits";
  readonly doNotRules: readonly string[];
  readonly verificationCommands: {
    readonly innerLoopScoped: readonly string[];
    readonly waveOrCommitGate: readonly string[];
    readonly schemaAndDiagramChecks: readonly string[];
    readonly crossOsDeferredAssertions?: readonly string[];
  };
  readonly commitRule: string;
  readonly contextCarryForward: readonly string[];
  readonly stopConditions: readonly string[];
}

export interface TaskExportSidecar {
  readonly schemaVersion: "ef-sidecar@1";
  readonly taskId: string;
  readonly packageRoot: string;
  readonly barrelExports: readonly {
    readonly fromFile: string;
    readonly symbols: readonly string[];
    readonly typeOnlySymbols?: readonly string[];
  }[];
  readonly dependencyRequests: readonly {
    readonly name: string;
    readonly requestedRange: string;
    readonly scope: "dependencies" | "devDependencies";
  }[];
  readonly routeOrRpcRegistrations: readonly {
    readonly registryId: string;
    readonly key: string;
    readonly importFile: string;
    readonly handlerSymbol: string;
  }[];
  readonly runtimeAssetGlobs: readonly string[];
}

export interface LedgerRow {
  readonly id: string;
  readonly runId: string;
  readonly taskCode: string;
  readonly sequenceOrder: number;
  readonly waveId: string;
  readonly waveIndex: number;
  readonly waveLabel: string;
  readonly title: string;
  readonly riskRoute: CombinationRiskRoute;
  readonly riskScore: number;
  readonly isMilestoneGate: boolean;
  readonly status: CombinationTaskStatus;
  readonly attemptsCount: number;
  readonly commitSha: string | null;
  readonly wipSnapshotBranch: string | null;
  readonly proofSummary: string | null;
  readonly findingsResolved: readonly string[];
  readonly startedAt: number | null;
  readonly completedAt: number | null;
}

export interface SuiteRunSummary {
  readonly suite: string;
  readonly files: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
}

export interface DeferredOsAssertion {
  readonly suiteName: string;
  readonly testName: string;
  readonly requiredOs: "win32" | "darwin";
  readonly justification: string;
  readonly preservedIntact: true;
}

export interface WaveGateReceipt {
  readonly id: string;
  readonly runId: string;
  readonly waveId: string;
  readonly executionOs: ExecutionOsPlatform;
  readonly verifiedCommitSha: string;
  readonly buildPassed: boolean;
  readonly typecheckPassed: boolean;
  readonly lintPassed: boolean;
  readonly lintHeapMb: number | null;
  readonly schemaTestPassed: boolean;
  readonly diagramsCheckPassed: boolean;
  readonly productExecuted: boolean;
  readonly suitesSummary: readonly SuiteRunSummary[];
  readonly deferredOsAssertions: readonly DeferredOsAssertion[];
  readonly workingTreeClean: boolean;
  readonly createdAt: number;
}

export interface CombinationRunRecord {
  readonly id: string;
  readonly projectId: string;
  readonly triggerMode: CombinationTriggerMode;
  readonly sizingTier: SizingTier;
  readonly status: CombinationStatus;
  readonly mainBranch: string;
  readonly mainSha: string;
  readonly integrationBranch: string;
  readonly integrationHeadSha: string;
  readonly integrationWorktreePath: string;
  readonly handoffBranch: string | null;
  readonly handoffHeadSha: string | null;
  readonly remoteRepoUrl: string | null;
  readonly leaseOwner: string | null;
  readonly leaseAcquiredAt: number | null;
  readonly totalUnits: number;
  readonly totalChunks: number;
  readonly totalFindings: number;
  readonly totalTasks: number;
  readonly completedTasks: number;
  readonly validatorPassed: boolean;
  readonly osPlatformStarted: ExecutionOsPlatform;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CombinationDirtyPatchRecord {
  readonly id: string;
  readonly runId: string;
  readonly unitId: string;
  readonly branchName: string;
  readonly dirtyFiles: readonly string[];
  readonly patchRelPath: string;
  readonly patchSha256: string;
  readonly byteSize: number;
  readonly captureMethod: DirtyPatchCaptureMethod;
  readonly applyStatus: DirtyPatchApplyStatus;
  readonly appliedInTaskId: string | null;
  readonly createdAt: number;
}

export interface AuditChunkRecord {
  readonly id: string;
  readonly runId: string;
  readonly passNumber: number;
  readonly chunkNumber: number;
  readonly domainLabel: string;
  readonly unitIds: readonly string[];
  readonly filesInspected: readonly string[];
  readonly radarHits: readonly unknown[];
  readonly reportMarkdownSha256: string | null;
  readonly status: "pending" | "in_progress" | "done" | "failed";
  readonly tokensInput: number;
  readonly tokensOutput: number;
  readonly tokensCached: number;
  readonly completedAt: number | null;
}

export interface CombinationWaveRecord {
  readonly id: string;
  readonly runId: string;
  readonly waveIndex: number;
  readonly waveLabel: string;
  readonly milestoneCode: string | null;
  readonly dependencyRationale: string;
  readonly proofGateSpec: string;
  readonly status: CombinationWaveStatus;
  readonly certifiedCommitSha: string | null;
  readonly certifiedAt: number | null;
}

export interface CombinationCommandRun {
  readonly cmd: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly summary: string;
}

export interface CombinationExecutionLogEntry {
  readonly id: number;
  readonly runId: string;
  readonly taskId: string | null;
  readonly taskCode: string | null;
  readonly waveId: string | null;
  readonly actorRole: CombinationActorRole;
  readonly modelId: string;
  readonly entryKind: CombinationLogEntryKind;
  readonly baseHeadSha: string;
  readonly newHeadSha: string | null;
  readonly branchesMerged: readonly string[];
  readonly patchesApplied: readonly string[];
  readonly findingsFixed: readonly string[];
  readonly filesChanged: readonly string[];
  readonly commandsRun: readonly CombinationCommandRun[];
  readonly narrativeMarkdown: string;
  readonly createdAt: number;
}

export interface CombinationHandoffRecord {
  readonly runId: string;
  readonly projectId: string;
  readonly remoteRepoUrl: string | null;
  readonly handoffBranch: string;
  readonly handoffHeadSha: string;
  readonly lastIntegrationSha: string;
  readonly nextTaskCode: string | null;
  readonly deferredOsChecksCount: number;
  readonly updatedAt: number;
}
