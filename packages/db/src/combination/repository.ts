import type {
  AuditChunkRecord,
  AuditChunkStatus,
  AuthorityRank,
  ChangedFileEntry,
  CombinationActorRole,
  CombinationCommandRun,
  CombinationDirtyPatchRecord,
  CombinationExecutionLogEntry,
  CombinationHandoffRecord,
  CombinationLogEntryKind,
  CombinationRiskRoute,
  CombinationRunRecord,
  CombinationStatus,
  CombinationTaskSpec,
  CombinationTaskStatus,
  CombinationTriggerMode,
  CombinationWaveRecord,
  CombinationWaveStatus,
  DeferredOsAssertion,
  DirtyPatchApplyStatus,
  DirtyPatchCaptureMethod,
  ExecutionOsPlatform,
  FileSymbolRef,
  FindingCategory,
  FindingSeverity,
  FindingStatus,
  InventoryClassification,
  InventoryUnit,
  LedgerRow,
  SeamFinding,
  SizingTier,
  SuiteRunSummary,
  WaveGateReceipt,
} from "@ef-harness/shared-contracts";
import { runImmediateTx } from "../driver/transactions.js";
import type { SqliteConnection } from "../driver/types.js";

type SqlRow = Record<string, unknown>;

function getRow(conn: SqliteConnection, sql: string, params?: Record<string, string | number | null>): SqlRow | undefined {
  return (params ? conn.get(sql, params) : conn.get(sql)) as SqlRow | undefined;
}

function allRows(conn: SqliteConnection, sql: string, params?: Record<string, string | number | null>): SqlRow[] {
  return (params ? conn.all(sql, params) : conn.all(sql)) as SqlRow[];
}

export interface CreateCombinationRunInput {
  readonly id: string;
  readonly projectId: string;
  readonly triggerMode: CombinationTriggerMode;
  readonly sizingTier: SizingTier;
  readonly status?: CombinationStatus;
  readonly mainBranch?: string;
  readonly mainSha: string;
  readonly integrationBranch?: string;
  readonly integrationHeadSha: string;
  readonly integrationWorktreePath: string;
  readonly remoteRepoUrl?: string | null;
  readonly leaseOwner?: string | null;
  readonly leaseAcquiredAt?: number | null;
  readonly osPlatformStarted: ExecutionOsPlatform;
  readonly now: number;
}

export interface UpsertWaveInput {
  readonly id: string;
  readonly runId: string;
  readonly waveIndex: number;
  readonly waveLabel: string;
  readonly milestoneCode: string | null;
  readonly dependencyRationale: string;
  readonly proofGateSpec: string;
  readonly status?: CombinationWaveStatus;
}

export interface UpsertTaskInput {
  readonly id: string;
  readonly runId: string;
  readonly taskCode: string;
  readonly sequenceOrder: number;
  readonly waveId: string;
  readonly title: string;
  readonly riskRoute: CombinationRiskRoute;
  readonly riskScore: number;
  readonly isMilestoneGate: boolean;
  readonly spec: CombinationTaskSpec;
  readonly renderedNonBlankLines: number;
  readonly specSha256: string;
  readonly status?: CombinationTaskStatus;
}

export interface TaskFindingLinkInput {
  readonly taskId: string;
  readonly findingId: string;
  readonly resolutionKind: "seam" | "local_defect";
}

export interface AppendExecutionLogInput {
  readonly runId: string;
  readonly taskId: string | null;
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

export interface ActiveRunOverviewRow {
  readonly id: string;
  readonly projectId: string;
  readonly triggerMode: CombinationTriggerMode;
  readonly sizingTier: SizingTier;
  readonly status: CombinationStatus;
  readonly mainSha: string;
  readonly integrationBranch: string;
  readonly integrationHeadSha: string;
  readonly leaseOwner: string | null;
  readonly leaseAcquiredAt: number | null;
  readonly totalTasks: number;
  readonly completedTasks: number;
  readonly openFindings: number;
  readonly unappliedPatches: number;
}

export interface NextPendingTaskRow {
  readonly id: string;
  readonly taskCode: string;
  readonly sequenceOrder: number;
  readonly waveId: string;
  readonly waveIndex: number;
  readonly waveLabel: string;
  readonly milestoneCode: string | null;
  readonly title: string;
  readonly riskRoute: CombinationRiskRoute;
  readonly riskScore: number;
  readonly isMilestoneGate: boolean;
  readonly spec: CombinationTaskSpec;
  readonly scoutDossierJson: string | null;
  readonly expectedPrevCommitSha: string | null;
}

export interface ScoutLookaheadRow {
  readonly id: string;
  readonly taskCode: string;
  readonly sequenceOrder: number;
  readonly spec: CombinationTaskSpec;
  readonly scoutDossierJson: string | null;
}

export interface RadarHeatmapRow {
  readonly radarClass: number | null;
  readonly totalHits: number;
  readonly openHits: number;
  readonly resolvedHits: number;
  readonly openCritical: number;
}

export interface ReadyToLandCheckRow {
  readonly runId: string;
  readonly status: CombinationStatus;
  readonly validatorPassed: boolean;
  readonly incompleteTasks: number;
  readonly openFindings: number;
  readonly pendingPatches: number;
  readonly latestProductExecuted: boolean | null;
  readonly unverifiedCrossOsGates: number;
}

export interface CombinationRunSummaryRow {
  readonly runId: string;
  readonly status: CombinationStatus;
  readonly sizingTier: SizingTier;
  readonly integrationHeadSha: string;
  readonly unitCount: number;
  readonly pendingPatches: number;
  readonly openFindings: number;
  readonly tasksDone: number;
  readonly tasksTotal: number;
  readonly gatesWithDeferredOsChecks: number;
}

function asStr(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`expected string for ${field}`);
  }
  return value;
}

function asOptStr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNum(value: unknown, field: string): number {
  if (typeof value !== "number") {
    throw new Error(`expected number for ${field}`);
  }
  return value;
}

function asOptNum(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function asBool(value: unknown, field: string): boolean {
  return asNum(value, field) === 1;
}

function parseJson<T>(value: unknown, field: string): T {
  return JSON.parse(asStr(value, field)) as T;
}

function mapRunRow(row: SqlRow): CombinationRunRecord {
  return {
    id: asStr(row.id, "id"),
    projectId: asStr(row.project_id, "project_id"),
    triggerMode: asStr(row.trigger_mode, "trigger_mode") as CombinationTriggerMode,
    sizingTier: asStr(row.sizing_tier, "sizing_tier") as SizingTier,
    status: asStr(row.status, "status") as CombinationStatus,
    mainBranch: asStr(row.main_branch, "main_branch"),
    mainSha: asStr(row.main_sha, "main_sha"),
    integrationBranch: asStr(row.integration_branch, "integration_branch"),
    integrationHeadSha: asStr(row.integration_head_sha, "integration_head_sha"),
    integrationWorktreePath: asStr(row.integration_worktree_path, "integration_worktree_path"),
    handoffBranch: asOptStr(row.handoff_branch),
    handoffHeadSha: asOptStr(row.handoff_head_sha),
    remoteRepoUrl: asOptStr(row.remote_repo_url),
    leaseOwner: asOptStr(row.lease_owner),
    leaseAcquiredAt: asOptNum(row.lease_acquired_at),
    totalUnits: asNum(row.total_units, "total_units"),
    totalChunks: asNum(row.total_chunks, "total_chunks"),
    totalFindings: asNum(row.total_findings, "total_findings"),
    totalTasks: asNum(row.total_tasks, "total_tasks"),
    completedTasks: asNum(row.completed_tasks, "completed_tasks"),
    validatorPassed: asBool(row.validator_passed, "validator_passed"),
    osPlatformStarted: asStr(row.os_platform_started, "os_platform_started") as ExecutionOsPlatform,
    createdAt: asNum(row.created_at, "created_at"),
    updatedAt: asNum(row.updated_at, "updated_at"),
  };
}

function mapUnitRow(row: SqlRow): InventoryUnit {
  return {
    id: asStr(row.id, "id"),
    runId: asStr(row.run_id, "run_id"),
    taskNum: asStr(row.task_num, "task_num"),
    branchName: asStr(row.branch_name, "branch_name"),
    commitSha: asStr(row.commit_sha, "commit_sha"),
    shortSha: asStr(row.short_sha, "short_sha"),
    commitSubject: asStr(row.commit_subject, "commit_subject"),
    worktreePath: asOptStr(row.worktree_path),
    classification: asStr(row.classification, "classification") as InventoryClassification,
    exclusionReason: asOptStr(row.exclusion_reason),
    changedFiles: parseJson<readonly ChangedFileEntry[]>(row.changed_files_json, "changed_files_json"),
    ownedRoots: parseJson<readonly string[]>(row.owned_roots_json, "owned_roots_json"),
    handoffSha256: asOptStr(row.handoff_sha256),
    assignedChunkId: asOptStr(row.assigned_chunk_id),
    assignedTaskId: asOptStr(row.assigned_task_id),
  };
}

function mapPatchRow(row: SqlRow): CombinationDirtyPatchRecord {
  return {
    id: asStr(row.id, "id"),
    runId: asStr(row.run_id, "run_id"),
    unitId: asStr(row.unit_id, "unit_id"),
    branchName: asStr(row.branch_name, "branch_name"),
    dirtyFiles: parseJson<readonly string[]>(row.dirty_files_json, "dirty_files_json"),
    patchRelPath: asStr(row.patch_rel_path, "patch_rel_path"),
    patchSha256: asStr(row.patch_sha256, "patch_sha256"),
    byteSize: asNum(row.byte_size, "byte_size"),
    captureMethod: asStr(row.capture_method, "capture_method") as DirtyPatchCaptureMethod,
    applyStatus: asStr(row.apply_status, "apply_status") as DirtyPatchApplyStatus,
    appliedInTaskId: asOptStr(row.applied_in_task_id),
    createdAt: asNum(row.created_at, "created_at"),
  };
}

function mapChunkRow(row: SqlRow): AuditChunkRecord {
  return {
    id: asStr(row.id, "id"),
    runId: asStr(row.run_id, "run_id"),
    passNumber: asNum(row.pass_number, "pass_number"),
    chunkNumber: asNum(row.chunk_number, "chunk_number"),
    domainLabel: asStr(row.domain_label, "domain_label"),
    unitIds: parseJson<readonly string[]>(row.unit_ids_json, "unit_ids_json"),
    filesInspected: parseJson<readonly string[]>(row.files_inspected_json, "files_inspected_json"),
    radarHits: parseJson<readonly unknown[]>(row.radar_hits_json, "radar_hits_json"),
    reportMarkdownSha256: asOptStr(row.report_markdown_sha256),
    status: asStr(row.status, "status") as AuditChunkStatus,
    tokensInput: asNum(row.tokens_input, "tokens_input"),
    tokensOutput: asNum(row.tokens_output, "tokens_output"),
    tokensCached: asNum(row.tokens_cached, "tokens_cached"),
    completedAt: asOptNum(row.completed_at),
  };
}

function mapFindingRow(row: SqlRow): SeamFinding {
  const rankRaw = asOptNum(row.authority_rank_resolved);
  return {
    id: asStr(row.id, "id"),
    runId: asStr(row.run_id, "run_id"),
    findingCode: asStr(row.finding_code, "finding_code"),
    chunkId: asOptStr(row.chunk_id),
    status: asStr(row.status, "status") as FindingStatus,
    severity: asStr(row.severity, "severity") as FindingSeverity,
    category: asStr(row.category, "category") as FindingCategory,
    radarClass: asOptNum(row.radar_class),
    affectedUnits: parseJson<readonly string[]>(row.affected_units_json, "affected_units_json"),
    filesAndSymbols: parseJson<readonly FileSymbolRef[]>(
      row.files_and_symbols_json,
      "files_and_symbols_json",
    ),
    actualImplementation: asStr(row.actual_implementation, "actual_implementation"),
    requiredArchitecture: asStr(row.required_architecture, "required_architecture"),
    authorityRankResolved: rankRaw as AuthorityRank | null,
    evidence: asStr(row.evidence, "evidence"),
    whyDefect: asStr(row.why_defect, "why_defect"),
    requiredCorrection: asStr(row.required_correction, "required_correction"),
    dependencies: parseJson<readonly string[]>(row.dependencies_json, "dependencies_json"),
    verificationRule: asStr(row.verification_rule, "verification_rule"),
    integrationPriority: asNum(row.integration_priority, "integration_priority"),
    resolvedCommitSha: asOptStr(row.resolved_commit_sha),
    resolvedAt: asOptNum(row.resolved_at),
  };
}

function mapWaveRow(row: SqlRow): CombinationWaveRecord {
  return {
    id: asStr(row.id, "id"),
    runId: asStr(row.run_id, "run_id"),
    waveIndex: asNum(row.wave_index, "wave_index"),
    waveLabel: asStr(row.wave_label, "wave_label"),
    milestoneCode: asOptStr(row.milestone_code),
    dependencyRationale: asStr(row.dependency_rationale, "dependency_rationale"),
    proofGateSpec: asStr(row.proof_gate_spec, "proof_gate_spec"),
    status: asStr(row.status, "status") as CombinationWaveStatus,
    certifiedCommitSha: asOptStr(row.certified_commit_sha),
    certifiedAt: asOptNum(row.certified_at),
  };
}

function mapLogRow(row: SqlRow): CombinationExecutionLogEntry {
  return {
    id: asNum(row.id, "id"),
    runId: asStr(row.run_id, "run_id"),
    taskId: asOptStr(row.task_id),
    taskCode: asOptStr(row.task_code),
    waveId: asOptStr(row.wave_id),
    actorRole: asStr(row.actor_role, "actor_role") as CombinationActorRole,
    modelId: asStr(row.model_id, "model_id"),
    entryKind: asStr(row.entry_kind, "entry_kind") as CombinationLogEntryKind,
    baseHeadSha: asStr(row.base_head_sha, "base_head_sha"),
    newHeadSha: asOptStr(row.new_head_sha),
    branchesMerged: parseJson<readonly string[]>(row.branches_merged_json, "branches_merged_json"),
    patchesApplied: parseJson<readonly string[]>(row.patches_applied_json, "patches_applied_json"),
    findingsFixed: parseJson<readonly string[]>(row.findings_fixed_json, "findings_fixed_json"),
    filesChanged: parseJson<readonly string[]>(row.files_changed_json, "files_changed_json"),
    commandsRun: parseJson<readonly CombinationCommandRun[]>(row.commands_run_json, "commands_run_json"),
    narrativeMarkdown: asStr(row.narrative_markdown, "narrative_markdown"),
    createdAt: asNum(row.created_at, "created_at"),
  };
}

function mapReceiptRow(row: SqlRow): WaveGateReceipt {
  return {
    id: asStr(row.id, "id"),
    runId: asStr(row.run_id, "run_id"),
    waveId: asStr(row.wave_id, "wave_id"),
    executionOs: asStr(row.execution_os, "execution_os") as ExecutionOsPlatform,
    verifiedCommitSha: asStr(row.verified_commit_sha, "verified_commit_sha"),
    buildPassed: asBool(row.build_passed, "build_passed"),
    typecheckPassed: asBool(row.typecheck_passed, "typecheck_passed"),
    lintPassed: asBool(row.lint_passed, "lint_passed"),
    lintHeapMb: asOptNum(row.lint_heap_mb),
    schemaTestPassed: asBool(row.schema_test_passed, "schema_test_passed"),
    diagramsCheckPassed: asBool(row.diagrams_check_passed, "diagrams_check_passed"),
    productExecuted: asBool(row.product_executed, "product_executed"),
    suitesSummary: parseJson<readonly SuiteRunSummary[]>(row.suites_summary_json, "suites_summary_json"),
    deferredOsAssertions: parseJson<readonly DeferredOsAssertion[]>(
      row.deferred_os_assertions_json,
      "deferred_os_assertions_json",
    ),
    workingTreeClean: asBool(row.working_tree_clean, "working_tree_clean"),
    createdAt: asNum(row.created_at, "created_at"),
  };
}

export class CombinationRepository {
  constructor(private readonly db: SqliteConnection) {}

  createRun(input: CreateCombinationRunInput): CombinationRunRecord {
    return runImmediateTx(this.db, () => {
      this.db.run(
        `INSERT INTO combination_runs (
          id, project_id, trigger_mode, sizing_tier, status,
          main_branch, main_sha, integration_branch, integration_head_sha,
          integration_worktree_path, remote_repo_url, lease_owner, lease_acquired_at,
          os_platform_started, created_at, updated_at
        ) VALUES (
          :id, :project_id, :trigger_mode, :sizing_tier, :status,
          :main_branch, :main_sha, :integration_branch, :integration_head_sha,
          :integration_worktree_path, :remote_repo_url, :lease_owner, :lease_acquired_at,
          :os_platform_started, :created_at, :updated_at
        )`,
        {
          id: input.id,
          project_id: input.projectId,
          trigger_mode: input.triggerMode,
          sizing_tier: input.sizingTier,
          status: input.status ?? "INVENTORY_SCANNING",
          main_branch: input.mainBranch ?? "main",
          main_sha: input.mainSha,
          integration_branch: input.integrationBranch ?? "harness/integration",
          integration_head_sha: input.integrationHeadSha,
          integration_worktree_path: input.integrationWorktreePath,
          remote_repo_url: input.remoteRepoUrl ?? null,
          lease_owner: input.leaseOwner ?? null,
          lease_acquired_at: input.leaseAcquiredAt ?? null,
          os_platform_started: input.osPlatformStarted,
          created_at: input.now,
          updated_at: input.now,
        },
      );
      const row = getRow(this.db, "SELECT * FROM combination_runs WHERE id = :id", { id: input.id });
      if (!row) throw new Error(`failed to read created combination_run ${input.id}`);
      return mapRunRow(row);
    });
  }

  updateRunStatus(
    runId: string,
    status: CombinationStatus,
    updatedAt: number,
    patch?: {
      readonly integrationHeadSha?: string;
      readonly handoffBranch?: string | null;
      readonly handoffHeadSha?: string | null;
      readonly leaseOwner?: string | null;
      readonly leaseAcquiredAt?: number | null;
      readonly validatorPassed?: boolean;
    },
  ): void {
    runImmediateTx(this.db, () => {
      const sets: string[] = ["status = :status", "updated_at = :updated_at"];
      const params: Record<string, string | number | null> = {
        id: runId,
        status,
        updated_at: updatedAt,
      };
      if (patch?.integrationHeadSha !== undefined) {
        sets.push("integration_head_sha = :integration_head_sha");
        params.integration_head_sha = patch.integrationHeadSha;
      }
      if (patch?.handoffBranch !== undefined) {
        sets.push("handoff_branch = :handoff_branch");
        params.handoff_branch = patch.handoffBranch;
      }
      if (patch?.handoffHeadSha !== undefined) {
        sets.push("handoff_head_sha = :handoff_head_sha");
        params.handoff_head_sha = patch.handoffHeadSha;
      }
      if (patch?.leaseOwner !== undefined) {
        sets.push("lease_owner = :lease_owner");
        params.lease_owner = patch.leaseOwner;
      }
      if (patch?.leaseAcquiredAt !== undefined) {
        sets.push("lease_acquired_at = :lease_acquired_at");
        params.lease_acquired_at = patch.leaseAcquiredAt;
      }
      if (patch?.validatorPassed !== undefined) {
        sets.push("validator_passed = :validator_passed");
        params.validator_passed = patch.validatorPassed ? 1 : 0;
      }
      this.db.run(`UPDATE combination_runs SET ${sets.join(", ")} WHERE id = :id`, params);
    });
  }

  upsertInventoryUnits(runId: string, units: readonly InventoryUnit[], now: number): void {
    runImmediateTx(this.db, () => {
      for (const unit of units) {
        this.db.run(
          `INSERT INTO combination_inventory_units (
            id, run_id, task_num, branch_name, commit_sha, short_sha, commit_subject,
            worktree_path, classification, exclusion_reason, changed_files_json,
            owned_roots_json, handoff_sha256, assigned_chunk_id, assigned_task_id
          ) VALUES (
            :id, :run_id, :task_num, :branch_name, :commit_sha, :short_sha, :commit_subject,
            :worktree_path, :classification, :exclusion_reason, :changed_files_json,
            :owned_roots_json, :handoff_sha256, :assigned_chunk_id, :assigned_task_id
          )
          ON CONFLICT (id) DO UPDATE SET
            commit_sha = excluded.commit_sha,
            short_sha = excluded.short_sha,
            commit_subject = excluded.commit_subject,
            worktree_path = excluded.worktree_path,
            classification = excluded.classification,
            exclusion_reason = excluded.exclusion_reason,
            changed_files_json = excluded.changed_files_json,
            owned_roots_json = excluded.owned_roots_json,
            handoff_sha256 = excluded.handoff_sha256,
            assigned_chunk_id = excluded.assigned_chunk_id,
            assigned_task_id = excluded.assigned_task_id`,
          {
            id: unit.id,
            run_id: runId,
            task_num: unit.taskNum,
            branch_name: unit.branchName,
            commit_sha: unit.commitSha,
            short_sha: unit.shortSha,
            commit_subject: unit.commitSubject,
            worktree_path: unit.worktreePath,
            classification: unit.classification,
            exclusion_reason: unit.exclusionReason,
            changed_files_json: JSON.stringify(unit.changedFiles),
            owned_roots_json: JSON.stringify(unit.ownedRoots),
            handoff_sha256: unit.handoffSha256,
            assigned_chunk_id: unit.assignedChunkId,
            assigned_task_id: unit.assignedTaskId,
          },
        );
      }
      this.db.run(
        `UPDATE combination_runs
            SET total_units = (SELECT COUNT(*) FROM combination_inventory_units WHERE run_id = :run_id),
                updated_at = :updated_at
          WHERE id = :run_id`,
        { run_id: runId, updated_at: now },
      );
    });
  }

  recordDirtyPatch(patch: CombinationDirtyPatchRecord): void {
    runImmediateTx(this.db, () => {
      this.db.run(
        `INSERT INTO combination_dirty_patches (
          id, run_id, unit_id, branch_name, dirty_files_json, patch_rel_path,
          patch_sha256, byte_size, capture_method, apply_status, applied_in_task_id, created_at
        ) VALUES (
          :id, :run_id, :unit_id, :branch_name, :dirty_files_json, :patch_rel_path,
          :patch_sha256, :byte_size, :capture_method, :apply_status, :applied_in_task_id, :created_at
        )
        ON CONFLICT (id) DO UPDATE SET
          dirty_files_json = excluded.dirty_files_json,
          patch_rel_path = excluded.patch_rel_path,
          patch_sha256 = excluded.patch_sha256,
          byte_size = excluded.byte_size,
          apply_status = excluded.apply_status,
          applied_in_task_id = excluded.applied_in_task_id`,
        {
          id: patch.id,
          run_id: patch.runId,
          unit_id: patch.unitId,
          branch_name: patch.branchName,
          dirty_files_json: JSON.stringify(patch.dirtyFiles),
          patch_rel_path: patch.patchRelPath,
          patch_sha256: patch.patchSha256,
          byte_size: patch.byteSize,
          capture_method: patch.captureMethod,
          apply_status: patch.applyStatus,
          applied_in_task_id: patch.appliedInTaskId,
          created_at: patch.createdAt,
        },
      );
    });
  }

  updateDirtyPatchStatus(
    patchId: string,
    applyStatus: DirtyPatchApplyStatus,
    appliedInTaskId: string | null,
  ): void {
    runImmediateTx(this.db, () => {
      this.db.run(
        `UPDATE combination_dirty_patches
            SET apply_status = :apply_status,
                applied_in_task_id = :applied_in_task_id
          WHERE id = :id`,
        { id: patchId, apply_status: applyStatus, applied_in_task_id: appliedInTaskId },
      );
    });
  }

  upsertAuditChunk(chunk: AuditChunkRecord, now: number): void {
    runImmediateTx(this.db, () => {
      this.db.run(
        `INSERT INTO audit_chunks (
          id, run_id, pass_number, chunk_number, domain_label, unit_ids_json,
          files_inspected_json, radar_hits_json, report_markdown_sha256, status,
          tokens_input, tokens_output, tokens_cached, completed_at
        ) VALUES (
          :id, :run_id, :pass_number, :chunk_number, :domain_label, :unit_ids_json,
          :files_inspected_json, :radar_hits_json, :report_markdown_sha256, :status,
          :tokens_input, :tokens_output, :tokens_cached, :completed_at
        )
        ON CONFLICT (id) DO UPDATE SET
          files_inspected_json = excluded.files_inspected_json,
          radar_hits_json = excluded.radar_hits_json,
          report_markdown_sha256 = excluded.report_markdown_sha256,
          status = excluded.status,
          tokens_input = excluded.tokens_input,
          tokens_output = excluded.tokens_output,
          tokens_cached = excluded.tokens_cached,
          completed_at = excluded.completed_at`,
        {
          id: chunk.id,
          run_id: chunk.runId,
          pass_number: chunk.passNumber,
          chunk_number: chunk.chunkNumber,
          domain_label: chunk.domainLabel,
          unit_ids_json: JSON.stringify(chunk.unitIds),
          files_inspected_json: JSON.stringify(chunk.filesInspected),
          radar_hits_json: JSON.stringify(chunk.radarHits),
          report_markdown_sha256: chunk.reportMarkdownSha256,
          status: chunk.status,
          tokens_input: chunk.tokensInput,
          tokens_output: chunk.tokensOutput,
          tokens_cached: chunk.tokensCached,
          completed_at: chunk.completedAt,
        },
      );
      this.db.run(
        `UPDATE combination_runs
            SET total_chunks = (SELECT COUNT(*) FROM audit_chunks WHERE run_id = :run_id),
                updated_at = :updated_at
          WHERE id = :run_id`,
        { run_id: chunk.runId, updated_at: now },
      );
    });
  }

  upsertFinding(finding: SeamFinding, now: number): void {
    runImmediateTx(this.db, () => {
      this.db.run(
        `INSERT INTO audit_findings (
          id, run_id, finding_code, chunk_id, status, severity, category,
          radar_class, affected_units_json, files_and_symbols_json,
          actual_implementation, required_architecture, authority_rank_resolved,
          evidence, why_defect, required_correction, dependencies_json,
          verification_rule, integration_priority, resolved_commit_sha, resolved_at
        ) VALUES (
          :id, :run_id, :finding_code, :chunk_id, :status, :severity, :category,
          :radar_class, :affected_units_json, :files_and_symbols_json,
          :actual_implementation, :required_architecture, :authority_rank_resolved,
          :evidence, :why_defect, :required_correction, :dependencies_json,
          :verification_rule, :integration_priority, :resolved_commit_sha, :resolved_at
        )
        ON CONFLICT (id) DO UPDATE SET
          status = excluded.status,
          severity = excluded.severity,
          category = excluded.category,
          radar_class = excluded.radar_class,
          affected_units_json = excluded.affected_units_json,
          files_and_symbols_json = excluded.files_and_symbols_json,
          actual_implementation = excluded.actual_implementation,
          required_architecture = excluded.required_architecture,
          authority_rank_resolved = excluded.authority_rank_resolved,
          evidence = excluded.evidence,
          why_defect = excluded.why_defect,
          required_correction = excluded.required_correction,
          dependencies_json = excluded.dependencies_json,
          verification_rule = excluded.verification_rule,
          integration_priority = excluded.integration_priority,
          resolved_commit_sha = excluded.resolved_commit_sha,
          resolved_at = excluded.resolved_at`,
        {
          id: finding.id,
          run_id: finding.runId,
          finding_code: finding.findingCode,
          chunk_id: finding.chunkId,
          status: finding.status,
          severity: finding.severity,
          category: finding.category,
          radar_class: finding.radarClass,
          affected_units_json: JSON.stringify(finding.affectedUnits),
          files_and_symbols_json: JSON.stringify(finding.filesAndSymbols),
          actual_implementation: finding.actualImplementation,
          required_architecture: finding.requiredArchitecture,
          authority_rank_resolved: finding.authorityRankResolved,
          evidence: finding.evidence,
          why_defect: finding.whyDefect,
          required_correction: finding.requiredCorrection,
          dependencies_json: JSON.stringify(finding.dependencies),
          verification_rule: finding.verificationRule,
          integration_priority: finding.integrationPriority,
          resolved_commit_sha: finding.resolvedCommitSha,
          resolved_at: finding.resolvedAt,
        },
      );
      this.db.run(
        `UPDATE combination_runs
            SET total_findings = (SELECT COUNT(*) FROM audit_findings WHERE run_id = :run_id),
                updated_at = :updated_at
          WHERE id = :run_id`,
        { run_id: finding.runId, updated_at: now },
      );
    });
  }

  resolveFinding(findingId: string, resolvedCommitSha: string, resolvedAt: number): void {
    runImmediateTx(this.db, () => {
      this.db.run(
        `UPDATE audit_findings
            SET status = 'RESOLVED',
                resolved_commit_sha = :resolved_commit_sha,
                resolved_at = :resolved_at
          WHERE id = :id`,
        {
          id: findingId,
          resolved_commit_sha: resolvedCommitSha,
          resolved_at: resolvedAt,
        },
      );
    });
  }

  savePlan(
    runId: string,
    waves: readonly UpsertWaveInput[],
    tasks: readonly UpsertTaskInput[],
    taskFindings: readonly TaskFindingLinkInput[],
    validatorPassed: boolean,
    now: number,
  ): void {
    runImmediateTx(this.db, () => {
      for (const wave of waves) {
        this.db.run(
          `INSERT INTO combination_waves (
            id, run_id, wave_index, wave_label, milestone_code,
            dependency_rationale, proof_gate_spec, status
          ) VALUES (
            :id, :run_id, :wave_index, :wave_label, :milestone_code,
            :dependency_rationale, :proof_gate_spec, :status
          )
          ON CONFLICT (id) DO UPDATE SET
            wave_label = excluded.wave_label,
            milestone_code = excluded.milestone_code,
            dependency_rationale = excluded.dependency_rationale,
            proof_gate_spec = excluded.proof_gate_spec`,
          {
            id: wave.id,
            run_id: runId,
            wave_index: wave.waveIndex,
            wave_label: wave.waveLabel,
            milestone_code: wave.milestoneCode,
            dependency_rationale: wave.dependencyRationale,
            proof_gate_spec: wave.proofGateSpec,
            status: wave.status ?? "pending",
          },
        );
      }

      for (const task of tasks) {
        this.db.run(
          `INSERT INTO combination_tasks (
            id, run_id, task_code, sequence_order, wave_id, title,
            risk_route, risk_score, is_milestone_gate, spec_json,
            rendered_non_blank_lines, spec_sha256, status
          ) VALUES (
            :id, :run_id, :task_code, :sequence_order, :wave_id, :title,
            :risk_route, :risk_score, :is_milestone_gate, :spec_json,
            :rendered_non_blank_lines, :spec_sha256, :status
          )
          ON CONFLICT (id) DO UPDATE SET
            sequence_order = excluded.sequence_order,
            wave_id = excluded.wave_id,
            title = excluded.title,
            risk_route = excluded.risk_route,
            risk_score = excluded.risk_score,
            is_milestone_gate = excluded.is_milestone_gate,
            spec_json = excluded.spec_json,
            rendered_non_blank_lines = excluded.rendered_non_blank_lines,
            spec_sha256 = excluded.spec_sha256`,
          {
            id: task.id,
            run_id: runId,
            task_code: task.taskCode,
            sequence_order: task.sequenceOrder,
            wave_id: task.waveId,
            title: task.title,
            risk_route: task.riskRoute,
            risk_score: task.riskScore,
            is_milestone_gate: task.isMilestoneGate ? 1 : 0,
            spec_json: JSON.stringify(task.spec),
            rendered_non_blank_lines: task.renderedNonBlankLines,
            spec_sha256: task.specSha256,
            status: task.status ?? "pending",
          },
        );
      }

      for (const link of taskFindings) {
        this.db.run(
          `INSERT INTO combination_task_findings (task_id, finding_id, resolution_kind)
           VALUES (:task_id, :finding_id, :resolution_kind)
           ON CONFLICT (task_id, finding_id) DO UPDATE SET
             resolution_kind = excluded.resolution_kind`,
          {
            task_id: link.taskId,
            finding_id: link.findingId,
            resolution_kind: link.resolutionKind,
          },
        );
      }

      this.db.run(
        `UPDATE combination_runs
            SET total_tasks = (SELECT COUNT(*) FROM combination_tasks WHERE run_id = :run_id),
                validator_passed = :validator_passed,
                updated_at = :updated_at
          WHERE id = :run_id`,
        {
          run_id: runId,
          validator_passed: validatorPassed ? 1 : 0,
          updated_at: now,
        },
      );
    });
  }

  updateTaskStatus(
    taskId: string,
    status: CombinationTaskStatus,
    now: number,
    patch?: {
      readonly attemptsCount?: number;
      readonly commitSha?: string | null;
      readonly wipSnapshotBranch?: string | null;
      readonly proofSummary?: string | null;
      readonly scoutDossierJson?: string | null;
      readonly startedAt?: number | null;
      readonly completedAt?: number | null;
    },
  ): void {
    runImmediateTx(this.db, () => {
      const sets: string[] = ["status = :status"];
      const params: Record<string, string | number | null> = { id: taskId, status };
      if (patch?.attemptsCount !== undefined) {
        sets.push("attempts_count = :attempts_count");
        params.attempts_count = patch.attemptsCount;
      }
      if (patch?.commitSha !== undefined) {
        sets.push("commit_sha = :commit_sha");
        params.commit_sha = patch.commitSha;
      }
      if (patch?.wipSnapshotBranch !== undefined) {
        sets.push("wip_snapshot_branch = :wip_snapshot_branch");
        params.wip_snapshot_branch = patch.wipSnapshotBranch;
      }
      if (patch?.proofSummary !== undefined) {
        sets.push("proof_summary = :proof_summary");
        params.proof_summary = patch.proofSummary;
      }
      if (patch?.scoutDossierJson !== undefined) {
        sets.push("scout_dossier_json = :scout_dossier_json");
        params.scout_dossier_json = patch.scoutDossierJson;
      }
      if (patch?.startedAt !== undefined) {
        sets.push("started_at = :started_at");
        params.started_at = patch.startedAt;
      }
      if (patch?.completedAt !== undefined) {
        sets.push("completed_at = :completed_at");
        params.completed_at = patch.completedAt;
      }
      this.db.run(`UPDATE combination_tasks SET ${sets.join(", ")} WHERE id = :id`, params);
      const taskRow = getRow(this.db, "SELECT run_id FROM combination_tasks WHERE id = :id", { id: taskId });
      if (taskRow) {
        const runId = asStr(taskRow.run_id, "run_id");
        this.db.run(
          `UPDATE combination_runs
              SET completed_tasks = (SELECT COUNT(*) FROM combination_tasks WHERE run_id = :run_id AND status = 'done'),
                  updated_at = :updated_at
            WHERE id = :run_id`,
          { run_id: runId, updated_at: now },
        );
      }
    });
  }

  appendExecutionLog(entry: AppendExecutionLogInput): CombinationExecutionLogEntry {
    return runImmediateTx(this.db, () => {
      const result = this.db.run(
        `INSERT INTO combination_execution_log (
          run_id, task_id, wave_id, actor_role, model_id, entry_kind,
          base_head_sha, new_head_sha, branches_merged_json, patches_applied_json,
          findings_fixed_json, files_changed_json, commands_run_json,
          narrative_markdown, created_at
        ) VALUES (
          :run_id, :task_id, :wave_id, :actor_role, :model_id, :entry_kind,
          :base_head_sha, :new_head_sha, :branches_merged_json, :patches_applied_json,
          :findings_fixed_json, :files_changed_json, :commands_run_json,
          :narrative_markdown, :created_at
        )`,
        {
          run_id: entry.runId,
          task_id: entry.taskId,
          wave_id: entry.waveId,
          actor_role: entry.actorRole,
          model_id: entry.modelId,
          entry_kind: entry.entryKind,
          base_head_sha: entry.baseHeadSha,
          new_head_sha: entry.newHeadSha,
          branches_merged_json: JSON.stringify(entry.branchesMerged),
          patches_applied_json: JSON.stringify(entry.patchesApplied),
          findings_fixed_json: JSON.stringify(entry.findingsFixed),
          files_changed_json: JSON.stringify(entry.filesChanged),
          commands_run_json: JSON.stringify(entry.commandsRun),
          narrative_markdown: entry.narrativeMarkdown,
          created_at: entry.createdAt,
        },
      );
      const insertedId = Number(result.lastInsertRowid);
      const row = getRow(this.db, 
        `SELECT l.*, t.task_code
           FROM combination_execution_log l
           LEFT JOIN combination_tasks t ON t.id = l.task_id
          WHERE l.id = :id`,
        { id: insertedId },
      );
      if (!row) throw new Error(`failed to read inserted combination_execution_log ${insertedId}`);
      return mapLogRow(row);
    });
  }

  recordWaveGateReceipt(receipt: WaveGateReceipt): void {
    runImmediateTx(this.db, () => {
      this.db.run(
        `INSERT INTO wave_gate_receipts (
          id, run_id, wave_id, execution_os, verified_commit_sha,
          build_passed, typecheck_passed, lint_passed, lint_heap_mb,
          schema_test_passed, diagrams_check_passed, product_executed,
          suites_summary_json, deferred_os_assertions_json, working_tree_clean, created_at
        ) VALUES (
          :id, :run_id, :wave_id, :execution_os, :verified_commit_sha,
          :build_passed, :typecheck_passed, :lint_passed, :lint_heap_mb,
          :schema_test_passed, :diagrams_check_passed, :product_executed,
          :suites_summary_json, :deferred_os_assertions_json, :working_tree_clean, :created_at
        )`,
        {
          id: receipt.id,
          run_id: receipt.runId,
          wave_id: receipt.waveId,
          execution_os: receipt.executionOs,
          verified_commit_sha: receipt.verifiedCommitSha,
          build_passed: receipt.buildPassed ? 1 : 0,
          typecheck_passed: receipt.typecheckPassed ? 1 : 0,
          lint_passed: receipt.lintPassed ? 1 : 0,
          lint_heap_mb: receipt.lintHeapMb,
          schema_test_passed: receipt.schemaTestPassed ? 1 : 0,
          diagrams_check_passed: receipt.diagramsCheckPassed ? 1 : 0,
          product_executed: receipt.productExecuted ? 1 : 0,
          suites_summary_json: JSON.stringify(receipt.suitesSummary),
          deferred_os_assertions_json: JSON.stringify(receipt.deferredOsAssertions),
          working_tree_clean: receipt.workingTreeClean ? 1 : 0,
          created_at: receipt.createdAt,
        },
      );
      const passed =
        receipt.buildPassed &&
        receipt.typecheckPassed &&
        receipt.lintPassed &&
        receipt.schemaTestPassed &&
        receipt.diagramsCheckPassed &&
        receipt.workingTreeClean;
      this.db.run(
        `UPDATE combination_waves
            SET status = :status,
                certified_commit_sha = :certified_commit_sha,
                certified_at = :certified_at
          WHERE id = :wave_id`,
        {
          wave_id: receipt.waveId,
          status: passed ? "passed" : "failed",
          certified_commit_sha: passed ? receipt.verifiedCommitSha : null,
          certified_at: passed ? receipt.createdAt : null,
        },
      );
    });
  }

  upsertGlobalHandoff(globalDb: SqliteConnection, handoff: CombinationHandoffRecord): void {
    runImmediateTx(globalDb, () => {
      globalDb.run(
        `INSERT INTO combination_handoffs (
          run_id, project_id, remote_repo_url, handoff_branch, handoff_head_sha,
          last_integration_sha, next_task_code, deferred_os_checks_count, updated_at
        ) VALUES (
          :run_id, :project_id, :remote_repo_url, :handoff_branch, :handoff_head_sha,
          :last_integration_sha, :next_task_code, :deferred_os_checks_count, :updated_at
        )
        ON CONFLICT (run_id) DO UPDATE SET
          remote_repo_url = excluded.remote_repo_url,
          handoff_branch = excluded.handoff_branch,
          handoff_head_sha = excluded.handoff_head_sha,
          last_integration_sha = excluded.last_integration_sha,
          next_task_code = excluded.next_task_code,
          deferred_os_checks_count = excluded.deferred_os_checks_count,
          updated_at = excluded.updated_at`,
        {
          run_id: handoff.runId,
          project_id: handoff.projectId,
          remote_repo_url: handoff.remoteRepoUrl,
          handoff_branch: handoff.handoffBranch,
          handoff_head_sha: handoff.handoffHeadSha,
          last_integration_sha: handoff.lastIntegrationSha,
          next_task_code: handoff.nextTaskCode,
          deferred_os_checks_count: handoff.deferredOsChecksCount,
          updated_at: handoff.updatedAt,
        },
      );
    });
  }

  getGlobalHandoff(globalDb: SqliteConnection, runId: string): CombinationHandoffRecord | null {
    const row = getRow(globalDb, "SELECT * FROM combination_handoffs WHERE run_id = :run_id", {
      run_id: runId,
    });
    if (!row) return null;
    return {
      runId: asStr(row.run_id, "run_id"),
      projectId: asStr(row.project_id, "project_id"),
      remoteRepoUrl: asOptStr(row.remote_repo_url),
      handoffBranch: asStr(row.handoff_branch, "handoff_branch"),
      handoffHeadSha: asStr(row.handoff_head_sha, "handoff_head_sha"),
      lastIntegrationSha: asStr(row.last_integration_sha, "last_integration_sha"),
      nextTaskCode: asOptStr(row.next_task_code),
      deferredOsChecksCount: asNum(row.deferred_os_checks_count, "deferred_os_checks_count"),
      updatedAt: asNum(row.updated_at, "updated_at"),
    };
  }

  // --- Standard Reads ---

  getRunById(runId: string): CombinationRunRecord | null {
    const row = getRow(this.db, "SELECT * FROM combination_runs WHERE id = :id", { id: runId });
    return row ? mapRunRow(row) : null;
  }

  getRunSummary(runId: string): CombinationRunSummaryRow | null {
    const row = getRow(this.db, "SELECT * FROM combination_run_summary WHERE run_id = :run_id", {
      run_id: runId,
    });
    if (!row) return null;
    return {
      runId: asStr(row.run_id, "run_id"),
      status: asStr(row.status, "status") as CombinationStatus,
      sizingTier: asStr(row.sizing_tier, "sizing_tier") as SizingTier,
      integrationHeadSha: asStr(row.integration_head_sha, "integration_head_sha"),
      unitCount: asNum(row.unit_count, "unit_count"),
      pendingPatches: asNum(row.pending_patches, "pending_patches"),
      openFindings: asNum(row.open_findings, "open_findings"),
      tasksDone: asNum(row.tasks_done, "tasks_done"),
      tasksTotal: asNum(row.tasks_total, "tasks_total"),
      gatesWithDeferredOsChecks: asNum(
        row.gates_with_deferred_os_checks,
        "gates_with_deferred_os_checks",
      ),
    };
  }

  listInventoryUnits(runId: string): readonly InventoryUnit[] {
    return allRows(this.db, "SELECT * FROM combination_inventory_units WHERE run_id = :run_id ORDER BY task_num ASC", {
        run_id: runId,
      })
      .map(mapUnitRow);
  }

  listDirtyPatches(runId: string): readonly CombinationDirtyPatchRecord[] {
    return allRows(this.db, "SELECT * FROM combination_dirty_patches WHERE run_id = :run_id ORDER BY id ASC", {
        run_id: runId,
      })
      .map(mapPatchRow);
  }

  listAuditChunks(runId: string): readonly AuditChunkRecord[] {
    return allRows(this.db, 
        "SELECT * FROM audit_chunks WHERE run_id = :run_id ORDER BY pass_number ASC, chunk_number ASC",
        { run_id: runId },
      )
      .map(mapChunkRow);
  }

  listFindings(runId: string): readonly SeamFinding[] {
    return allRows(this.db, 
        "SELECT * FROM audit_findings WHERE run_id = :run_id ORDER BY integration_priority ASC, finding_code ASC",
        { run_id: runId },
      )
      .map(mapFindingRow);
  }

  listWaves(runId: string): readonly CombinationWaveRecord[] {
    return allRows(this.db, "SELECT * FROM combination_waves WHERE run_id = :run_id ORDER BY wave_index ASC", {
        run_id: runId,
      })
      .map(mapWaveRow);
  }

  listTasksWithSpecs(runId: string): readonly {
    readonly row: LedgerRow;
    readonly spec: CombinationTaskSpec;
  }[] {
    const rows = allRows(this.db, 
      `SELECT t.*, w.wave_index, w.wave_label
         FROM combination_tasks t
         JOIN combination_waves w ON w.id = t.wave_id
        WHERE t.run_id = :run_id
        ORDER BY t.sequence_order ASC`,
      { run_id: runId },
    );
    return rows.map((row) => {
      const taskId = asStr(row.id, "id");
      const findingCodes = allRows(this.db, 
          `SELECT f.finding_code
             FROM combination_task_findings ctf
             JOIN audit_findings f ON f.id = ctf.finding_id
            WHERE ctf.task_id = :task_id
            ORDER BY f.finding_code ASC`,
          { task_id: taskId },
        )
        .map((r) => asStr(r.finding_code, "finding_code"));
      const spec = parseJson<CombinationTaskSpec>(row.spec_json, "spec_json");
      return {
        row: {
          id: taskId,
          runId: asStr(row.run_id, "run_id"),
          taskCode: asStr(row.task_code, "task_code"),
          sequenceOrder: asNum(row.sequence_order, "sequence_order"),
          waveId: asStr(row.wave_id, "wave_id"),
          waveIndex: asNum(row.wave_index, "wave_index"),
          waveLabel: asStr(row.wave_label, "wave_label"),
          title: asStr(row.title, "title"),
          riskRoute: asStr(row.risk_route, "risk_route") as CombinationRiskRoute,
          riskScore: asNum(row.risk_score, "risk_score"),
          isMilestoneGate: asBool(row.is_milestone_gate, "is_milestone_gate"),
          status: asStr(row.status, "status") as CombinationTaskStatus,
          attemptsCount: asNum(row.attempts_count, "attempts_count"),
          commitSha: asOptStr(row.commit_sha),
          wipSnapshotBranch: asOptStr(row.wip_snapshot_branch),
          proofSummary: asOptStr(row.proof_summary),
          findingsResolved: findingCodes,
          startedAt: asOptNum(row.started_at),
          completedAt: asOptNum(row.completed_at),
        },
        spec,
      };
    });
  }

  listWaveGateReceipts(runId: string): readonly WaveGateReceipt[] {
    return allRows(this.db, "SELECT * FROM wave_gate_receipts WHERE run_id = :run_id ORDER BY created_at ASC", {
        run_id: runId,
      })
      .map(mapReceiptRow);
  }

  // --- Appendix A Diagnostic Queries (1..10) ---

  getActiveRunOverview(projectId: string): ActiveRunOverviewRow | null {
    const row = getRow(this.db, 
      `SELECT
        r.id,
        r.project_id,
        r.trigger_mode,
        r.sizing_tier,
        r.status,
        r.main_sha,
        r.integration_branch,
        r.integration_head_sha,
        r.lease_owner,
        r.lease_acquired_at,
        (SELECT COUNT(*) FROM combination_tasks t WHERE t.run_id = r.id) AS total_tasks,
        (SELECT COUNT(*) FROM combination_tasks t WHERE t.run_id = r.id AND t.status = 'done') AS completed_tasks,
        (SELECT COUNT(*) FROM audit_findings f WHERE f.run_id = r.id AND f.status IN ('CONFIRMED','UNVERIFIED','BLOCKED')) AS open_findings,
        (SELECT COUNT(*) FROM combination_dirty_patches p WHERE p.run_id = r.id AND p.apply_status IN ('pending','bound_to_task','conflict_halted')) AS unapplied_patches
      FROM combination_runs r
      WHERE r.project_id = :project_id
        AND r.status NOT IN ('LANDED', 'ABORTED')
      ORDER BY r.updated_at DESC
      LIMIT 1`,
      { project_id: projectId },
    );
    if (!row) return null;
    return {
      id: asStr(row.id, "id"),
      projectId: asStr(row.project_id, "project_id"),
      triggerMode: asStr(row.trigger_mode, "trigger_mode") as CombinationTriggerMode,
      sizingTier: asStr(row.sizing_tier, "sizing_tier") as SizingTier,
      status: asStr(row.status, "status") as CombinationStatus,
      mainSha: asStr(row.main_sha, "main_sha"),
      integrationBranch: asStr(row.integration_branch, "integration_branch"),
      integrationHeadSha: asStr(row.integration_head_sha, "integration_head_sha"),
      leaseOwner: asOptStr(row.lease_owner),
      leaseAcquiredAt: asOptNum(row.lease_acquired_at),
      totalTasks: asNum(row.total_tasks, "total_tasks"),
      completedTasks: asNum(row.completed_tasks, "completed_tasks"),
      openFindings: asNum(row.open_findings, "open_findings"),
      unappliedPatches: asNum(row.unapplied_patches, "unapplied_patches"),
    };
  }

  getNextPendingTask(runId: string): NextPendingTaskRow | null {
    const row = getRow(this.db, 
      `SELECT
        t.id,
        t.task_code,
        t.sequence_order,
        t.wave_id,
        w.wave_index,
        w.wave_label,
        w.milestone_code,
        t.title,
        t.risk_route,
        t.risk_score,
        t.is_milestone_gate,
        t.spec_json,
        t.scout_dossier_json,
        (
          SELECT prev.commit_sha
          FROM combination_tasks prev
          WHERE prev.run_id = t.run_id
            AND prev.sequence_order = t.sequence_order - 1
        ) AS expected_prev_commit_sha
      FROM combination_tasks t
      JOIN combination_waves w ON w.id = t.wave_id
      WHERE t.run_id = :run_id
        AND t.status IN ('pending', 'scouting')
      ORDER BY t.sequence_order ASC
      LIMIT 1`,
      { run_id: runId },
    );
    if (!row) return null;
    return {
      id: asStr(row.id, "id"),
      taskCode: asStr(row.task_code, "task_code"),
      sequenceOrder: asNum(row.sequence_order, "sequence_order"),
      waveId: asStr(row.wave_id, "wave_id"),
      waveIndex: asNum(row.wave_index, "wave_index"),
      waveLabel: asStr(row.wave_label, "wave_label"),
      milestoneCode: asOptStr(row.milestone_code),
      title: asStr(row.title, "title"),
      riskRoute: asStr(row.risk_route, "risk_route") as CombinationRiskRoute,
      riskScore: asNum(row.risk_score, "risk_score"),
      isMilestoneGate: asBool(row.is_milestone_gate, "is_milestone_gate"),
      spec: parseJson<CombinationTaskSpec>(row.spec_json, "spec_json"),
      scoutDossierJson: asOptStr(row.scout_dossier_json),
      expectedPrevCommitSha: asOptStr(row.expected_prev_commit_sha),
    };
  }

  getScoutLookaheadQueue(
    runId: string,
    currentSequenceOrder: number,
    windowSize: number,
  ): readonly ScoutLookaheadRow[] {
    return allRows(this.db, 
        `SELECT
          t.id,
          t.task_code,
          t.sequence_order,
          t.spec_json,
          t.scout_dossier_json
        FROM combination_tasks t
        WHERE t.run_id = :run_id
          AND t.status IN ('pending', 'scouting')
          AND t.sequence_order > :current_sequence_order
          AND t.sequence_order <= :current_sequence_order + :window_size
        ORDER BY t.sequence_order ASC`,
        {
          run_id: runId,
          current_sequence_order: currentSequenceOrder,
          window_size: windowSize,
        },
      )
      .map((row) => ({
        id: asStr(row.id, "id"),
        taskCode: asStr(row.task_code, "task_code"),
        sequenceOrder: asNum(row.sequence_order, "sequence_order"),
        spec: parseJson<CombinationTaskSpec>(row.spec_json, "spec_json"),
        scoutDossierJson: asOptStr(row.scout_dossier_json),
      }));
  }

  getUnmappedInventoryUnits(
    runId: string,
  ): readonly { id: string; taskNum: string; branchName: string; classification: InventoryClassification }[] {
    return allRows(this.db, 
        `SELECT
          u.id,
          u.task_num,
          u.branch_name,
          u.classification
        FROM combination_inventory_units u
        WHERE u.run_id = :run_id
          AND u.classification <> 'superseded_empty'
          AND (
            u.assigned_task_id IS NULL
            OR NOT EXISTS (
              SELECT 1 FROM combination_tasks t WHERE t.id = u.assigned_task_id
            )
          )`,
        { run_id: runId },
      )
      .map((row) => ({
        id: asStr(row.id, "id"),
        taskNum: asStr(row.task_num, "task_num"),
        branchName: asStr(row.branch_name, "branch_name"),
        classification: asStr(row.classification, "classification") as InventoryClassification,
      }));
  }

  getUnboundDirtyPatches(
    runId: string,
  ): readonly { id: string; branchName: string; patchRelPath: string; patchSha256: string; applyStatus: DirtyPatchApplyStatus }[] {
    return allRows(this.db, 
        `SELECT
          p.id,
          p.branch_name,
          p.patch_rel_path,
          p.patch_sha256,
          p.apply_status
        FROM combination_dirty_patches p
        WHERE p.run_id = :run_id
          AND p.apply_status = 'pending'`,
        { run_id: runId },
      )
      .map((row) => ({
        id: asStr(row.id, "id"),
        branchName: asStr(row.branch_name, "branch_name"),
        patchRelPath: asStr(row.patch_rel_path, "patch_rel_path"),
        patchSha256: asStr(row.patch_sha256, "patch_sha256"),
        applyStatus: asStr(row.apply_status, "apply_status") as DirtyPatchApplyStatus,
      }));
  }

  getUnresolvedPlanFindings(
    runId: string,
  ): readonly { id: string; findingCode: string; status: FindingStatus; severity: FindingSeverity; category: FindingCategory }[] {
    return allRows(this.db, 
        `SELECT
          f.id,
          f.finding_code,
          f.status,
          f.severity,
          f.category
        FROM audit_findings f
        WHERE f.run_id = :run_id
          AND (
            f.status = 'UNVERIFIED'
            OR (
              f.status IN ('CONFIRMED', 'BLOCKED')
              AND NOT EXISTS (
                SELECT 1 FROM combination_task_findings ctf WHERE ctf.finding_id = f.id
              )
            )
          )`,
        { run_id: runId },
      )
      .map((row) => ({
        id: asStr(row.id, "id"),
        findingCode: asStr(row.finding_code, "finding_code"),
        status: asStr(row.status, "status") as FindingStatus,
        severity: asStr(row.severity, "severity") as FindingSeverity,
        category: asStr(row.category, "category") as FindingCategory,
      }));
  }

  getRadarHeatmap(runId: string): readonly RadarHeatmapRow[] {
    return allRows(this.db, 
        `SELECT
          f.radar_class,
          COUNT(*) AS total_hits,
          SUM(CASE WHEN f.status IN ('CONFIRMED','UNVERIFIED','BLOCKED') THEN 1 ELSE 0 END) AS open_hits,
          SUM(CASE WHEN f.status = 'RESOLVED' THEN 1 ELSE 0 END) AS resolved_hits,
          SUM(CASE WHEN f.severity = 'CRITICAL' AND f.status <> 'RESOLVED' THEN 1 ELSE 0 END) AS open_critical
        FROM audit_findings f
        WHERE f.run_id = :run_id
        GROUP BY f.radar_class
        ORDER BY f.radar_class ASC`,
        { run_id: runId },
      )
      .map((row) => ({
        radarClass: asOptNum(row.radar_class),
        totalHits: asNum(row.total_hits, "total_hits"),
        openHits: asNum(row.open_hits, "open_hits"),
        resolvedHits: asNum(row.resolved_hits, "resolved_hits"),
        openCritical: asNum(row.open_critical, "open_critical"),
      }));
  }

  getDeferredOsAssertions(runId: string): readonly {
    readonly receiptId: string;
    readonly waveIndex: number;
    readonly waveLabel: string;
    readonly executionOs: ExecutionOsPlatform;
    readonly verifiedCommitSha: string;
    readonly productExecuted: boolean;
    readonly deferredOsAssertions: readonly DeferredOsAssertion[];
    readonly createdAt: number;
  }[] {
    return allRows(this.db, 
        `SELECT
          g.id AS receipt_id,
          w.wave_index,
          w.wave_label,
          g.execution_os,
          g.verified_commit_sha,
          g.product_executed,
          g.deferred_os_assertions_json,
          g.created_at
        FROM wave_gate_receipts g
        JOIN combination_waves w ON w.id = g.wave_id
        WHERE g.run_id = :run_id
          AND json_array_length(g.deferred_os_assertions_json) > 0
        ORDER BY w.wave_index ASC`,
        { run_id: runId },
      )
      .map((row) => ({
        receiptId: asStr(row.receipt_id, "receipt_id"),
        waveIndex: asNum(row.wave_index, "wave_index"),
        waveLabel: asStr(row.wave_label, "wave_label"),
        executionOs: asStr(row.execution_os, "execution_os") as ExecutionOsPlatform,
        verifiedCommitSha: asStr(row.verified_commit_sha, "verified_commit_sha"),
        productExecuted: asBool(row.product_executed, "product_executed"),
        deferredOsAssertions: parseJson<readonly DeferredOsAssertion[]>(
          row.deferred_os_assertions_json,
          "deferred_os_assertions_json",
        ),
        createdAt: asNum(row.created_at, "created_at"),
      }));
  }

  getExecutionLogTail(
    runId: string,
    afterId: number,
    limitRows: number,
  ): readonly CombinationExecutionLogEntry[] {
    return allRows(this.db, 
        `SELECT
          l.*,
          t.task_code
        FROM combination_execution_log l
        LEFT JOIN combination_tasks t ON t.id = l.task_id
        WHERE l.run_id = :run_id
          AND l.id > :after_id
        ORDER BY l.id ASC
        LIMIT :limit_rows`,
        {
          run_id: runId,
          after_id: afterId,
          limit_rows: limitRows,
        },
      )
      .map(mapLogRow);
  }

  getReadyToLandCheck(runId: string): ReadyToLandCheckRow | null {
    const row = getRow(this.db, 
      `SELECT
        r.id AS run_id,
        r.status,
        r.validator_passed,
        (SELECT COUNT(*) FROM combination_tasks t WHERE t.run_id = r.id AND t.status <> 'done') AS incomplete_tasks,
        (SELECT COUNT(*) FROM audit_findings f WHERE f.run_id = r.id AND f.status IN ('CONFIRMED','UNVERIFIED','BLOCKED')) AS open_findings,
        (SELECT COUNT(*) FROM combination_dirty_patches p WHERE p.run_id = r.id AND p.apply_status IN ('pending','bound_to_task','conflict_halted')) AS pending_patches,
        (SELECT g.product_executed FROM wave_gate_receipts g JOIN combination_waves w ON w.id = g.wave_id WHERE g.run_id = r.id ORDER BY w.wave_index DESC, g.created_at DESC LIMIT 1) AS latest_product_executed,
        (SELECT COUNT(*) FROM wave_gate_receipts g WHERE g.run_id = r.id AND json_array_length(g.deferred_os_assertions_json) > 0) AS unverified_cross_os_gates
      FROM combination_runs r
      WHERE r.id = :run_id`,
      { run_id: runId },
    );
    if (!row) return null;
    const latestExec = asOptNum(row.latest_product_executed);
    return {
      runId: asStr(row.run_id, "run_id"),
      status: asStr(row.status, "status") as CombinationStatus,
      validatorPassed: asBool(row.validator_passed, "validator_passed"),
      incompleteTasks: asNum(row.incomplete_tasks, "incomplete_tasks"),
      openFindings: asNum(row.open_findings, "open_findings"),
      pendingPatches: asNum(row.pending_patches, "pending_patches"),
      latestProductExecuted: latestExec === null ? null : latestExec === 1,
      unverifiedCrossOsGates: asNum(row.unverified_cross_os_gates, "unverified_cross_os_gates"),
    };
  }
}
