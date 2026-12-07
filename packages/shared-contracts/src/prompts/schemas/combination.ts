import { z } from "zod";
import { withHonestExit } from "../blocked.js";
import {
  COMBINATION_RISK_ROUTES,
  EXECUTION_OS_PLATFORMS,
  FINDING_CATEGORIES,
  FINDING_SEVERITIES,
} from "../../combination/vocabulary.js";

export const FileSymbolRefSchema = z
  .object({
    path: z.string().min(1),
    lineStart: z.number().int().min(1),
    lineEnd: z.number().int().min(1),
    symbol: z.string().min(1),
  })
  .strict();

export const AuditFindingDraftSchema = z
  .object({
    tempId: z.string().regex(/^CAND-\d{3}$/),
    status: z.enum(["CONFIRMED", "UNVERIFIED", "BLOCKED"]),
    severity: z.enum(FINDING_SEVERITIES),
    category: z.enum(FINDING_CATEGORIES),
    radarClass: z.number().int().min(1).max(12),
    affectedTaskNums: z.array(z.string().min(1)).min(1),
    filesAndSymbols: z.array(FileSymbolRefSchema).min(1),
    actualImplementation: z.string().min(20),
    requiredArchitecture: z.string().min(15),
    authorityRankClaimed: z.number().int().min(1).max(8),
    evidence: z.string().min(20),
    whyDefect: z.string().min(15),
    requiredCorrection: z.string().min(20),
    dependencies: z.array(z.string()),
    verificationRule: z.string().min(10),
    integrationPriority: z.number().int().min(1).max(10),
  })
  .strict();

export const IntegrationAuditorOutputSchema = z
  .object({
    contractVersion: z.literal("integration-auditor@1"),
    chunkId: z.string().min(1),
    verifiedLocalStrengths: z.array(
      z
        .object({
          taskNum: z.string(),
          summary: z.string().min(10),
          citation: FileSymbolRefSchema,
        })
        .strict(),
    ),
    findings: z.array(AuditFindingDraftSchema),
    sharedFileConflicts: z.array(
      z
        .object({
          path: z.string(),
          competingTaskNums: z.array(z.string()).min(2),
          resolutionStrategy: z.string().min(10),
        })
        .strict(),
    ),
    uninspectedFollowUps: z.array(z.string()),
  })
  .strict();

export const IntegrationAuditorV1Schema = withHonestExit(IntegrationAuditorOutputSchema);
export type IntegrationAuditorV1 = z.infer<typeof IntegrationAuditorV1Schema>;

export const CombinationPlannerOutputSchema = z
  .object({
    contractVersion: z.literal("combination-planner@1"),
    status: z.enum(["planned", "incomplete_audit", "blocked_authority_conflict"]),
    missingFindingIds: z.array(z.string()).optional(),
    blockers: z.array(
      z
        .object({
          sourceAPath: z.string(),
          sourceAExcerpt: z.string(),
          sourceBPath: z.string(),
          sourceBExcerpt: z.string(),
          conflictingInvariant: z.string(),
        })
        .strict(),
    ),
    waves: z.array(
      z
        .object({
          waveIndex: z.number().int().min(0),
          waveLabel: z.string().min(3),
          milestoneCode: z.string().nullable(),
          dependencyRationale: z.string().min(15),
          proofGateSpec: z.string().min(15),
        })
        .strict(),
    ),
    tasks: z.array(
      z
        .object({
          id: z.string().regex(/^C\d{2,3}$/),
          waveIndex: z.number().int().min(0),
          title: z.string().min(5),
          riskTier: z.enum(COMBINATION_RISK_ROUTES).optional(),
          isMilestoneGate: z.boolean(),
          estimatedTouchesSecurityOrDb: z.boolean(),
          unitBranches: z.array(z.string()).min(1).max(4),
          architectureInvariants: z.array(z.string()).min(1),
          landNotes: z.array(z.string()),
          freezeContracts: z.array(z.string()).min(1),
          seamFixes: z.array(
            z
              .object({
                findingId: z.string().regex(/^F-\d{3}$/),
                summary: z.string().min(10),
                producerSide: z.string().min(5),
                consumerSide: z.string().min(5),
                exactEdit: z.string().min(15),
                proofAssertion: z.string().min(10),
              })
              .strict(),
          ),
          localDefects: z.array(
            z
              .object({
                findingId: z.string().regex(/^F-\d{3}$/),
                location: z.string().min(5),
                exactEdit: z.string().min(15),
              })
              .strict(),
          ),
          sharedFiles: z.array(z.string()),
          lockfilePolicy: z.enum(["reconcile_once_in_wave", "no_dep_edits"]),
          doNotRules: z.array(z.string()).min(1),
          innerLoopCommands: z.array(z.string()).min(1),
          waveOrCommitCommands: z.array(z.string()).min(1),
          contextCarryForward: z.array(z.string()).min(1),
          stopConditions: z.array(z.string()).min(1),
        })
        .strict(),
    ),
  })
  .strict();

export const CombinationPlannerV1Schema = withHonestExit(CombinationPlannerOutputSchema);
export type CombinationPlannerV1 = z.infer<typeof CombinationPlannerV1Schema>;

export const CombinationScoutOutputSchema = z
  .object({
    contractVersion: z.literal("combination-scout@1"),
    taskCode: z.string().regex(/^C\d{2,3}$/),
    scoutedAtHeadSha: z.string().regex(/^[0-9a-f]{40}$/),
    watchedFiles: z.array(
      z
        .object({
          path: z.string(),
          headBlobSha: z.string().nullable(),
          currentExportedSignatures: z.array(z.string()),
        })
        .strict(),
    ),
    mergeConflictPredictions: z.array(
      z
        .object({
          branch: z.string(),
          file: z.string(),
          conflictKind: z.enum(["both_modified", "add_add", "delete_modify", "clean"]),
          recommendedResolution: z.string(),
        })
        .strict(),
    ),
    dirtyPatchAssessments: z.array(
      z
        .object({
          patchId: z.string(),
          predictedCleanApply: z.boolean(),
          overlappingChangedFiles: z.array(z.string()),
          notes: z.string(),
        })
        .strict(),
    ),
    authorityCheckWarnings: z.array(z.string()),
    requiresWorkspaceInstall: z.boolean(),
  })
  .strict();

export const CombinationScoutV1Schema = withHonestExit(CombinationScoutOutputSchema);
export type CombinationScoutV1 = z.infer<typeof CombinationScoutV1Schema>;

export const CombinationExecutorOutputSchema = z
  .object({
    contractVersion: z.literal("combination-executor@1"),
    taskCode: z.string().regex(/^C\d{2,3}$/),
    outcome: z.enum(["done", "halted_stop", "blocked_needs_escalation"]),
    baseHeadSha: z.string().regex(/^[0-9a-f]{40}$/),
    newHeadSha: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
    branchesMerged: z.array(
      z
        .object({
          branch: z.string(),
          action: z.enum(["already_ancestor", "merged_no_ff"]),
        })
        .strict(),
    ),
    patchesApplied: z.array(
      z
        .object({
          patchId: z.string(),
          status: z.enum(["applied", "superseded_by_merge", "conflict_halted"]),
        })
        .strict(),
    ),
    findingsResolved: z.array(z.string().regex(/^F-\d{3}$/)),
    authorityOverridesApplied: z.array(
      z
        .object({
          planStatement: z.string(),
          authoritativeCitation: z.string(),
          actionTaken: z.string(),
        })
        .strict(),
    ),
    commandsExecuted: z
      .array(
        z
          .object({
            command: z.string(),
            exitCode: z.number().int(),
            passedCount: z.number().int().nullable(),
            failedCount: z.number().int().nullable(),
            skippedCount: z.number().int().nullable(),
            osDeferredCount: z.number().int().default(0),
            note: z.string(),
          })
          .strict(),
      )
      .min(1),
    alteredSignaturesForDownstream: z.array(z.string()),
    fixingRunNarrative: z.string().min(40),
    stopReason: z.string().nullable(),
  })
  .strict();

export const CombinationExecutorV1Schema = withHonestExit(CombinationExecutorOutputSchema);
export type CombinationExecutorV1 = z.infer<typeof CombinationExecutorV1Schema>;

export const WaveGateAuditorOutputSchema = z
  .object({
    contractVersion: z.literal("wave-gate-auditor@1"),
    waveIndex: z.number().int().min(0),
    executionOs: z.enum(EXECUTION_OS_PLATFORMS),
    verifiedCommitSha: z.string().regex(/^[0-9a-f]{40}$/),
    gateOutcome: z.enum(["passed", "passed_with_os_deferred", "failed"]),
    lintHeapMbUsed: z.number().int().nullable(),
    preflightBinariesChecked: z.array(z.string()),
    suiteResults: z
      .array(
        z
          .object({
            suiteName: z.string(),
            testFiles: z.number().int().min(0),
            passed: z.number().int().min(0),
            failed: z.number().int().min(0),
            skipped: z.number().int().min(0),
            exitCode: z.number().int(),
          })
          .strict(),
      )
      .min(1),
    deferredOsNativeAssertions: z.array(
      z
        .object({
          suiteName: z.string(),
          testName: z.string(),
          requiredOs: z.enum(["win32", "darwin"]),
          justification: z.string(),
          preservedIntact: z.literal(true),
        })
        .strict(),
    ),
    workingTreeClean: z.boolean(),
    auditSummaryMarkdown: z.string().min(30),
  })
  .strict();

export const WaveGateAuditorV1Schema = withHonestExit(WaveGateAuditorOutputSchema);
export type WaveGateAuditorV1 = z.infer<typeof WaveGateAuditorV1Schema>;
