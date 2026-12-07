export type CombinationSizingTier = "S" | "M" | "L";

export type SupportedStackId =
  | "typescript"
  | "javascript"
  | "python"
  | "go"
  | "rust"
  | "sql_schema"
  | "generic_fallback";

export type RuntimeBoundaryKind =
  | "browser_renderer"
  | "node_server"
  | "electron_main"
  | "electron_preload"
  | "python_worker"
  | "native_cli"
  | "sql_ddl"
  | "test_suite"
  | "e2e_gate";

export type InventoryUnitClassification =
  | "already_merged"
  | "active_unmerged"
  | "dirty_delta_present"
  | "superseded_empty";

export interface DirtyPatchRecord {
  readonly id: string;
  readonly unitId: string;
  readonly taskNumber: string;
  readonly branch: string;
  readonly worktreePath: string;
  readonly sha256: string;
  readonly patchBytes: Uint8Array;
  readonly patchPath?: string;
  readonly untrackedFiles: readonly string[];
  readonly applyStatus: "pending" | "bound_to_task" | "applied" | "conflict_halted";
}

export interface InventoryUnit {
  readonly id: string;
  readonly taskNumber: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly shortSha: string;
  readonly authorTimestamp: number;
  readonly commitSubject: string;
  readonly worktreePath: string | null;
  readonly worktreeMissing: boolean;
  readonly detachedHead: boolean;
  readonly classification: InventoryUnitClassification;
  readonly changedFiles: readonly string[];
  readonly dirtyFiles: readonly string[];
  readonly dirtyPatchIds: readonly string[];
  readonly excludedReason?: string;
}

export interface InventoryScanResult {
  readonly repoRoot: string;
  readonly mainBranch: string;
  readonly mainSha: string;
  readonly integrationBranch: string;
  readonly integrationSha: string;
  readonly units: readonly InventoryUnit[];
  readonly patches: readonly DirtyPatchRecord[];
  readonly exclusions: readonly {
    readonly unitId: string;
    readonly taskNumber: string;
    readonly branch: string;
    readonly reason: string;
  }[];
  readonly scannedAt: number;
}

export interface ParsedSymbolExport {
  readonly file: string;
  readonly symbolName: string;
  readonly kind: "function" | "class" | "interface" | "type" | "const" | "reexport" | "export_star" | "struct" | "enum";
  readonly normalizedSignature: string;
  readonly isAsync: boolean;
  readonly sourceModule?: string;
}

export interface ParsedImportEdge {
  readonly file: string;
  readonly moduleSpecifier: string;
  readonly importedNames: readonly string[];
  readonly isRelative: boolean;
  readonly isRuntimeBuiltin: boolean;
  readonly isTypeOnly?: boolean;
  readonly line: number;
}

export interface ShadowPortCandidate {
  readonly file: string;
  readonly line: number;
  readonly symbolName: string;
  readonly kind: "class" | "interface" | "function" | "factory";
  readonly matchedPattern: string;
  readonly wiredAsDefaultInFactory: boolean;
}

export interface ContractLiteralHit {
  readonly file: string;
  readonly line: number;
  readonly literal: string;
  readonly kind: "rpc_method" | "http_route" | "prompt_id" | "event_topic" | "enum_candidate" | "digest_format";
}

export interface SqlEnumConstraint {
  readonly file: string;
  readonly tableName: string;
  readonly columnName: string;
  readonly allowedValues: readonly string[];
  readonly line: number;
}

export interface DependencyIssue {
  readonly packageName: string;
  readonly importedInFile: string;
  readonly issue: "undeclared_runtime_dep" | "runtime_dep_in_devDependencies" | "workspace_protocol_mismatch";
}

export interface MissingAssetIssue {
  readonly assetPath: string;
  readonly referencedInFile: string;
  readonly reason: string;
}

export interface StackFileFacts {
  readonly exports: readonly ParsedSymbolExport[];
  readonly imports: readonly ParsedImportEdge[];
  readonly shadowPorts: readonly ShadowPortCandidate[];
  readonly contractLiterals: readonly ContractLiteralHit[];
  readonly assetReferences: readonly string[];
  readonly sqlConstraints?: readonly SqlEnumConstraint[];
}

export interface StackScannerAdapter {
  readonly stackId: SupportedStackId;
  readonly fileExtensions: readonly string[];
  canParseFile(relPath: string): boolean;
  extractFileFacts(input: {
    relPath: string;
    content: string;
    workspaceManifestNames: ReadonlySet<string>;
  }): Promise<StackFileFacts>;
  verifyDeclaredDependencies(input: {
    packageRoot: string;
    manifestContent: string;
    observedImports: readonly ParsedImportEdge[];
    workspacePackages: ReadonlySet<string>;
  }): readonly DependencyIssue[];
  verifyNonCodeAssetsCopied(input: {
    packageRoot: string;
    manifestContent: string;
    assetReferences: readonly string[];
  }): readonly MissingAssetIssue[];
}

export type FindingSeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
export type FindingStatus = "UNVERIFIED" | "CONFIRMED" | "RESOLVED" | "BLOCKED" | "BASELINE_DEBT";

export type FindingCategory =
  | "EMPTY_BARREL_OR_SILO"
  | "SHADOW_PORT"
  | "ROGUE_DB_WRITER"
  | "RENDERER_NODE_BUILTIN"
  | "DIRTY_OR_SUPERSEDED"
  | "UNDECLARED_DEP_OR_ASSET"
  | "VOCAB_OR_ENUM_DRIFT"
  | "FAKE_EXIT_GATE"
  | "SECURITY_OR_COMPLIANCE"
  | "CONFIG_OR_LAYER_TRAP"
  | "SIGNATURE_OR_WIRE_CLASH"
  | "ALGORITHMIC_EDGE_CASE";

export interface RadarRuleDefinition {
  readonly id: string;
  readonly radarCategory: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
  readonly severity: FindingSeverity;
  readonly targetBoundaries: readonly RuntimeBoundaryKind[];
  readonly includeGlobs: readonly string[];
  readonly excludeGlobs?: readonly string[];
  readonly pattern: string;
  readonly flags?: string;
  readonly ignoreBaselineFingerprints: boolean;
  readonly remediationHint: string;
}

export interface RadarHit {
  readonly ruleId: string;
  readonly radarCategory: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
  readonly severity: FindingSeverity;
  readonly boundary: RuntimeBoundaryKind;
  readonly file: string;
  readonly line: number;
  readonly snippet: string;
  readonly fingerprint: string;
  readonly classification: "new_defect" | "baseline_debt";
  readonly remediationHint: string;
}

export interface BaselineDebtManifest {
  readonly fingerprints: ReadonlySet<string>;
}

export interface SeamFinding {
  readonly id: string;
  readonly unitIds: readonly string[];
  readonly category: FindingCategory;
  readonly radarCategory: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
  readonly severity: FindingSeverity;
  readonly status: FindingStatus;
  readonly summary: string;
  readonly producerLocation: string;
  readonly consumerLocation?: string;
  readonly exactEdit: string;
  readonly proofAssertion: string;
  readonly dependsOnFindingIds?: readonly string[];
  readonly isLocalDefect?: boolean;
  readonly touchesSecurityOrDb?: boolean;
}

export interface AstSeamScanSummary {
  readonly sharedFileCollisions: ReadonlyMap<string, readonly string[]>;
  readonly emptyBarrels: readonly { readonly packageRoot: string; readonly barrelPath: string; readonly exportCount: number; readonly siblingCount: number }[];
  readonly duplicateSymbols: readonly { readonly packageRoot: string; readonly symbolName: string; readonly owners: readonly { unitId: string; file: string; signature: string }[] }[];
  readonly shadowPorts: readonly { readonly unitId: string; readonly candidate: ShadowPortCandidate }[];
  readonly contractLiterals: readonly { readonly unitId: string; readonly hit: ContractLiteralHit }[];
  readonly dependencyIssues: readonly { readonly unitId: string; readonly issue: DependencyIssue }[];
  readonly assetIssues: readonly { readonly unitId: string; readonly issue: MissingAssetIssue }[];
  readonly sqlConstraints: readonly { readonly unitId: string; readonly constraint: SqlEnumConstraint }[];
}

export interface DomainChunk {
  readonly chunkId: string;
  readonly passIndex: 1 | 2 | 3 | 4 | 5 | 6;
  readonly passLabel: string;
  readonly unitIds: readonly string[];
  readonly highSignalFiles: readonly string[];
  readonly relatedFindingIds: readonly string[];
  readonly auditProgressCheatSheet: string;
}

export interface AuthoritySourceRule {
  readonly rank: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  readonly label: string;
  readonly sources: readonly string[];
  readonly symbol?: string;
  readonly citation: string;
  readonly claim: string;
  readonly excerpt: string;
}

export interface AuthorityResolutionResult {
  readonly findingId: string;
  readonly resolvedByRank: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  readonly authoritativeCitation: string;
  readonly canonicalClaim: string;
  readonly overriddenSides: readonly {
    readonly unitId: string;
    readonly conflictingClaim: string;
    readonly rank: number;
  }[];
  readonly isUnresolvableBlocker: boolean;
  readonly blockerDetail?: {
    readonly sourceA: { readonly path: string; readonly citation: string; readonly excerpt: string };
    readonly sourceB: { readonly path: string; readonly citation: string; readonly excerpt: string };
    readonly conflictingClaim: string;
  };
}

export interface CombinationTaskSpec {
  readonly id: string;
  readonly waveIndex: number;
  readonly waveLabel: string;
  readonly title: string;
  readonly riskTier: "pro" | "std";
  readonly isMilestoneGate: boolean;
  readonly estimatedTouchesSecurityOrDb: boolean;
  readonly unitBranches: readonly {
    readonly taskNum: string;
    readonly branch: string;
    readonly shortSha: string;
    readonly mergeAction: "already_ancestor" | "merge_no_ff";
    readonly dirtyPatchIds: readonly string[];
    readonly ownedRoots: readonly string[];
  }[];
  readonly architectureInvariants: readonly string[];
  readonly landNotes: readonly string[];
  readonly freezeContracts: readonly string[];
  readonly seamFixes: readonly {
    readonly findingId: string;
    readonly summary: string;
    readonly producerSide: string;
    readonly consumerSide: string;
    readonly exactEdit: string;
    readonly proofAssertion: string;
  }[];
  readonly localDefects: readonly {
    readonly findingId: string;
    readonly location: string;
    readonly exactEdit: string;
  }[];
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

export interface CombinationPlan {
  readonly goal: string;
  readonly sourcesRead: readonly string[];
  readonly inventory: InventoryScanResult;
  readonly contractAtlas: readonly string[];
  readonly seamRegister: readonly SeamFinding[];
  readonly resolutions: readonly AuthorityResolutionResult[];
  readonly waves: readonly {
    readonly waveIndex: number;
    readonly waveLabel: string;
    readonly milestoneCode?: string;
    readonly taskIds: readonly string[];
  }[];
  readonly blockers: readonly AuthorityResolutionResult[];
  readonly tasks: readonly CombinationTaskSpec[];
  readonly renderedMarkdown: string;
  readonly sizingTier: CombinationSizingTier;
}

export interface PlanValidationCheckResult {
  readonly checkNumber: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  readonly name: string;
  readonly passed: boolean;
  readonly details: string;
}

export interface PlanValidationReport {
  readonly valid: boolean;
  readonly checks: readonly PlanValidationCheckResult[];
}

export interface ScoutDossier {
  readonly taskCode: string;
  readonly scoutedAtHeadSha: string;
  readonly watchedFiles: readonly string[];
  readonly watchedFilesDigest: string;
  readonly diffSummary: readonly string[];
  readonly collidingPatches: readonly string[];
  readonly stale: boolean;
  readonly createdAt: number;
}

export interface DeferredOsAssertion {
  readonly testFile: string;
  readonly assertionName: string;
  readonly expectedOnPlatform: NodeJS.Platform;
  readonly executedOnPlatform: NodeJS.Platform;
  readonly reason: string;
}

export interface WaveGateReceipt {
  readonly receiptId: string;
  readonly waveIndex: number;
  readonly waveLabel: string;
  readonly verifiedCommitSha: string;
  readonly executionOs: NodeJS.Platform;
  readonly osPlatformStarted: NodeJS.Platform;
  readonly status: "passed" | "passed_with_os_deferred" | "failed";
  readonly heapFlagsUsed: string | null;
  readonly preflightPassed: boolean;
  readonly leakedPids: number;
  readonly productExecuted: boolean;
  readonly deferredOsAssertions: readonly DeferredOsAssertion[];
  readonly commandResults: readonly {
    readonly command: string;
    readonly exitCode: number;
    readonly durationMs: number;
  }[];
  readonly createdAt: number;
}

export type CombinationProjectKind =
  | "web_saas"
  | "web_static"
  | "api_service"
  | "cli_tool"
  | "desktop_electron"
  | "library_monorepo";

export interface CertificationReceipt {
  readonly runId: string;
  readonly projectKind: CombinationProjectKind;
  readonly verifiedHeadSha: string;
  readonly productExecuted: boolean;
  readonly workingTreeClean: boolean;
  readonly leakedPids: number;
  readonly openFindings: number;
  readonly pendingPatches: number;
  readonly incompleteTasks: number;
  readonly deferredOsAssertions: readonly DeferredOsAssertion[];
  readonly developerSignedOffDeferredOs: boolean;
  readonly consoleErrors: number;
  readonly server5xxErrors: number;
  readonly probesPassed: readonly string[];
  readonly certifiedAt: number;
}
