import { z } from "zod";

export const SIZING_TIERS = ["S", "M", "L"] as const;
export type SizingTier = (typeof SIZING_TIERS)[number];
export const SizingTierSchema = z.enum(SIZING_TIERS);

export const COMBINATION_TRIGGER_MODES = [
  "post_wave_auto",
  "pre_release_gate",
  "brownfield_rescue",
  "manual_trigger",
  "resumed_handoff",
] as const;
export type CombinationTriggerMode = (typeof COMBINATION_TRIGGER_MODES)[number];
export const CombinationTriggerModeSchema = z.enum(COMBINATION_TRIGGER_MODES);

export const COMBINATION_STATUSES = [
  "INVENTORY_SCANNING",
  "AST_AND_RADAR_SCANNING",
  "CHUNK_AUDITING",
  "CHECKPOINT_PAUSED",
  "BLOCKED_AUTHORITY_CONFLICT",
  "PLANNING_DAG",
  "VALIDATION_FAILED",
  "WAVE_EXECUTING",
  "HANDOFF_EXPORTED",
  "WAVE_GATE_VERIFYING",
  "WAVE_BLOCKED_ESCALATED",
  "PHASE9_LIVE_CERTIFYING",
  "READY_TO_LAND",
  "LANDED",
  "ABORTED",
] as const;
export type CombinationStatus = (typeof COMBINATION_STATUSES)[number];
export const CombinationStatusSchema = z.enum(COMBINATION_STATUSES);

export const INVENTORY_CLASSIFICATIONS = [
  "already_merged",
  "active_unmerged",
  "dirty_delta_present",
  "superseded_empty",
  "baseline_only",
] as const;
export type InventoryClassification = (typeof INVENTORY_CLASSIFICATIONS)[number];
export const InventoryClassificationSchema = z.enum(INVENTORY_CLASSIFICATIONS);

export const DIRTY_PATCH_CAPTURE_METHODS = [
  "git_diff_head_binary",
  "untracked_synthetic_bundle",
] as const;
export type DirtyPatchCaptureMethod = (typeof DIRTY_PATCH_CAPTURE_METHODS)[number];
export const DirtyPatchCaptureMethodSchema = z.enum(DIRTY_PATCH_CAPTURE_METHODS);

export const DIRTY_PATCH_APPLY_STATUSES = [
  "pending",
  "bound_to_task",
  "applied",
  "superseded_by_merge",
  "conflict_halted",
] as const;
export type DirtyPatchApplyStatus = (typeof DIRTY_PATCH_APPLY_STATUSES)[number];
export const DirtyPatchApplyStatusSchema = z.enum(DIRTY_PATCH_APPLY_STATUSES);

export const AUDIT_CHUNK_STATUSES = [
  "pending",
  "in_progress",
  "done",
  "failed",
] as const;
export type AuditChunkStatus = (typeof AUDIT_CHUNK_STATUSES)[number];
export const AuditChunkStatusSchema = z.enum(AUDIT_CHUNK_STATUSES);

export const FINDING_STATUSES = [
  "CONFIRMED",
  "UNVERIFIED",
  "BLOCKED",
  "DUPLICATE",
  "REJECTED",
  "RESOLVED",
] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];
export const FindingStatusSchema = z.enum(FINDING_STATUSES);

export const FINDING_SEVERITIES = [
  "CRITICAL",
  "HIGH",
  "MEDIUM",
  "LOW",
] as const;
export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];
export const FindingSeveritySchema = z.enum(FINDING_SEVERITIES);

export const FINDING_CATEGORIES = [
  "LOCAL_DEFECT",
  "INTEGRATION_SEAM",
  "CONTRACT_MISMATCH",
  "MISSING_WIRING",
  "SHARED_FILE_CONFLICT",
  "SCHEMA_MISMATCH",
  "ARCHITECTURE_VIOLATION",
  "SECURITY",
  "BUILD",
  "TEST_GAP",
] as const;
export type FindingCategory = (typeof FINDING_CATEGORIES)[number];
export const FindingCategorySchema = z.enum(FINDING_CATEGORIES);

export const COMBINATION_WAVE_STATUSES = [
  "pending",
  "executing",
  "gate_verifying",
  "passed",
  "failed",
] as const;
export type CombinationWaveStatus = (typeof COMBINATION_WAVE_STATUSES)[number];
export const CombinationWaveStatusSchema = z.enum(COMBINATION_WAVE_STATUSES);

export const COMBINATION_RISK_ROUTES = ["pro", "std"] as const;
export type CombinationRiskRoute = (typeof COMBINATION_RISK_ROUTES)[number];
export const CombinationRiskRouteSchema = z.enum(COMBINATION_RISK_ROUTES);

export const COMBINATION_TASK_STATUSES = [
  "pending",
  "scouting",
  "executing",
  "done",
  "halted_stop",
  "blocked_escalated",
  "skipped",
] as const;
export type CombinationTaskStatus = (typeof COMBINATION_TASK_STATUSES)[number];
export const CombinationTaskStatusSchema = z.enum(COMBINATION_TASK_STATUSES);

export const COMBINATION_ACTOR_ROLES = [
  "integrator_worker",
  "prep_scout",
  "gate_auditor",
  "coordinator",
  "human_override",
] as const;
export type CombinationActorRole = (typeof COMBINATION_ACTOR_ROLES)[number];
export const CombinationActorRoleSchema = z.enum(COMBINATION_ACTOR_ROLES);

export const COMBINATION_LOG_ENTRY_KINDS = [
  "task_complete",
  "patch_applied",
  "authority_override",
  "wave_gate",
  "reconcile_duplicate",
  "halt_stop",
  "cloud_handoff",
  "phase9_launch",
] as const;
export type CombinationLogEntryKind = (typeof COMBINATION_LOG_ENTRY_KINDS)[number];
export const CombinationLogEntryKindSchema = z.enum(COMBINATION_LOG_ENTRY_KINDS);

export const EXECUTION_OS_PLATFORMS = ["win32", "linux", "darwin"] as const;
export type ExecutionOsPlatform = (typeof EXECUTION_OS_PLATFORMS)[number];
export const ExecutionOsPlatformSchema = z.enum(EXECUTION_OS_PLATFORMS);

export const AUTHORITY_ORDER = [
  {
    rank: 1,
    label: "EXECUTABLE_SCHEMA_AND_DEEP_REVIEW",
    sources: ["schema/*.sql", "schema/schema-test.js", "architecture-deep-review.md"],
  },
  {
    rank: 2,
    label: "DATED_DESIGN_DECISIONS",
    sources: ["database-design.md", "kernel-schema-and-protocol.md", "open-design-questions.md"],
  },
  {
    rank: 3,
    label: "LOCKED_REVIEW_DECISIONS",
    sources: ["architecture-audit-response.md", "architecture-review-decisions.md", "decisions_table"],
  },
  {
    rank: 4,
    label: "DOMAIN_ARCH_SPECS_AND_DIAGRAMS",
    sources: ["settled_nodes", "docs/*.md", "diagrams/*.mmd"],
  },
  {
    rank: 5,
    label: "RESEARCH_SKILLS_AND_BENCHMARKS",
    sources: ["research/*.md", "skills/*/SKILL.md", "benchmarks/*.json"],
  },
  {
    rank: 6,
    label: "TASK_ASSIGNMENT_BRIEFS",
    sources: ["tasks_table", "IMPLEMENTATION_TASKS.md"],
  },
  {
    rank: 7,
    label: "WORKER_HANDOFF_CLAIMS",
    sources: [".agent-handoffs/*.md", "untrusted_claims"],
  },
  {
    rank: 8,
    label: "BRANCH_DISK_CODE",
    sources: ["worktrees", "task_branches"],
  },
] as const;

export type AuthorityRank = (typeof AUTHORITY_ORDER)[number]["rank"];
export type AuthorityLabel = (typeof AUTHORITY_ORDER)[number]["label"];

export const COMBINATION_RPC_METHODS = [
  "combination.audit.start",
  "combination.run.status",
  "combination.findings.list",
  "combination.blocker.resolve",
  "combination.plan.generate",
  "combination.wave.start",
  "combination.wave.pause",
  "combination.ledger.get",
  "combination.log.tail",
  "combination.handoff.export",
  "combination.certify.launch",
] as const;
export type CombinationRpcMethod = (typeof COMBINATION_RPC_METHODS)[number];

export const COMBINATION_OUTBOX_EVENT_TYPES = [
  "CombinationAuditStarted",
  "AuditChunkCompleted",
  "FindingConfirmed",
  "CombinationPlanValidated",
  "CombinationTaskStarted",
  "CombinationTaskCompleted",
  "WaveProofGatePassed",
  "CombinationHandoffExported",
  "CombinationRunCertified",
] as const;
export type CombinationOutboxEventType = (typeof COMBINATION_OUTBOX_EVENT_TYPES)[number];

export const COMBINATION_CHANNEL1_EVENT_TYPES = [
  "combination.scan.progress",
  "combination.chunk.completed",
  "combination.task.progress",
  "combination.scout.ready",
  "combination.log.appended",
  "combination.handoff.ready",
] as const;
export type CombinationChannel1EventType = (typeof COMBINATION_CHANNEL1_EVENT_TYPES)[number];
