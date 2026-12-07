import { SchemaInvariantError } from "./errors.js";
import type { MigrationDefinition, SqliteConnection } from "./types.js";

export const STATE_V6_MIGRATION_NAME = "state-v6-combination-subsystem";
export const GLOBAL_COMBINATION_HANDOFFS_MIGRATION_NAME = "global-v4-combination-handoffs";

export const STATE_V6_SQL = `
CREATE TABLE IF NOT EXISTS combination_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  trigger_mode TEXT NOT NULL CHECK (trigger_mode IN (
    'post_wave_auto', 'pre_release_gate', 'brownfield_rescue', 'manual_trigger', 'resumed_handoff'
  )),
  sizing_tier TEXT NOT NULL CHECK (sizing_tier IN ('S', 'M', 'L')),
  status TEXT NOT NULL CHECK (status IN (
    'INVENTORY_SCANNING', 'AST_AND_RADAR_SCANNING', 'CHUNK_AUDITING',
    'CHECKPOINT_PAUSED', 'BLOCKED_AUTHORITY_CONFLICT', 'PLANNING_DAG',
    'VALIDATION_FAILED', 'WAVE_EXECUTING', 'HANDOFF_EXPORTED',
    'WAVE_GATE_VERIFYING', 'WAVE_BLOCKED_ESCALATED', 'PHASE9_LIVE_CERTIFYING',
    'READY_TO_LAND', 'LANDED', 'ABORTED'
  )),
  main_branch TEXT NOT NULL DEFAULT 'main',
  main_sha TEXT NOT NULL,
  integration_branch TEXT NOT NULL DEFAULT 'harness/integration',
  integration_head_sha TEXT NOT NULL,
  integration_worktree_path TEXT NOT NULL,
  handoff_branch TEXT,
  handoff_head_sha TEXT,
  remote_repo_url TEXT,
  lease_owner TEXT,
  lease_acquired_at INTEGER,
  total_units INTEGER NOT NULL DEFAULT 0,
  total_chunks INTEGER NOT NULL DEFAULT 0,
  total_findings INTEGER NOT NULL DEFAULT 0,
  total_tasks INTEGER NOT NULL DEFAULT 0,
  completed_tasks INTEGER NOT NULL DEFAULT 0,
  validator_passed INTEGER NOT NULL DEFAULT 0 CHECK (validator_passed IN (0, 1)),
  os_platform_started TEXT NOT NULL CHECK (os_platform_started IN ('win32', 'linux', 'darwin')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_combination_runs_project_status
  ON combination_runs(project_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS combination_inventory_units (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  task_num TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  short_sha TEXT NOT NULL,
  commit_subject TEXT NOT NULL,
  worktree_path TEXT,
  classification TEXT NOT NULL CHECK (classification IN (
    'already_merged', 'active_unmerged', 'dirty_delta_present', 'superseded_empty', 'baseline_only'
  )),
  exclusion_reason TEXT,
  changed_files_json TEXT NOT NULL,
  owned_roots_json TEXT NOT NULL,
  handoff_sha256 TEXT,
  assigned_chunk_id TEXT,
  assigned_task_id TEXT,
  UNIQUE(run_id, branch_name)
) STRICT;

CREATE TABLE IF NOT EXISTS combination_dirty_patches (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  unit_id TEXT NOT NULL REFERENCES combination_inventory_units(id) ON DELETE CASCADE,
  branch_name TEXT NOT NULL,
  dirty_files_json TEXT NOT NULL,
  patch_rel_path TEXT NOT NULL,
  patch_sha256 TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  capture_method TEXT NOT NULL CHECK (capture_method IN ('git_diff_head_binary', 'untracked_synthetic_bundle')),
  apply_status TEXT NOT NULL DEFAULT 'pending' CHECK (apply_status IN (
    'pending', 'bound_to_task', 'applied', 'superseded_by_merge', 'conflict_halted'
  )),
  applied_in_task_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS audit_chunks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  pass_number INTEGER NOT NULL,
  chunk_number INTEGER NOT NULL,
  domain_label TEXT NOT NULL,
  unit_ids_json TEXT NOT NULL,
  files_inspected_json TEXT NOT NULL,
  radar_hits_json TEXT NOT NULL,
  report_markdown_sha256 TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'done', 'failed')),
  tokens_input INTEGER NOT NULL DEFAULT 0,
  tokens_output INTEGER NOT NULL DEFAULT 0,
  tokens_cached INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS audit_findings (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  finding_code TEXT NOT NULL,
  chunk_id TEXT REFERENCES audit_chunks(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('CONFIRMED', 'UNVERIFIED', 'BLOCKED', 'DUPLICATE', 'REJECTED', 'RESOLVED')),
  severity TEXT NOT NULL CHECK (severity IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW')),
  category TEXT NOT NULL CHECK (category IN (
    'LOCAL_DEFECT', 'INTEGRATION_SEAM', 'CONTRACT_MISMATCH', 'MISSING_WIRING',
    'SHARED_FILE_CONFLICT', 'SCHEMA_MISMATCH', 'ARCHITECTURE_VIOLATION',
    'SECURITY', 'BUILD', 'TEST_GAP'
  )),
  radar_class INTEGER CHECK (radar_class BETWEEN 1 AND 12),
  affected_units_json TEXT NOT NULL,
  files_and_symbols_json TEXT NOT NULL,
  actual_implementation TEXT NOT NULL,
  required_architecture TEXT NOT NULL,
  authority_rank_resolved INTEGER CHECK (authority_rank_resolved BETWEEN 1 AND 8),
  evidence TEXT NOT NULL,
  why_defect TEXT NOT NULL,
  required_correction TEXT NOT NULL,
  dependencies_json TEXT NOT NULL,
  verification_rule TEXT NOT NULL,
  integration_priority INTEGER NOT NULL,
  resolved_commit_sha TEXT,
  resolved_at INTEGER,
  UNIQUE(run_id, finding_code)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_audit_findings_run_status
  ON audit_findings(run_id, status, severity);

CREATE TABLE IF NOT EXISTS combination_waves (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  wave_index INTEGER NOT NULL,
  wave_label TEXT NOT NULL,
  milestone_code TEXT,
  dependency_rationale TEXT NOT NULL,
  proof_gate_spec TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'executing', 'gate_verifying', 'passed', 'failed'
  )),
  certified_commit_sha TEXT,
  certified_at INTEGER,
  UNIQUE(run_id, wave_index)
) STRICT;

CREATE TABLE IF NOT EXISTS combination_tasks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  task_code TEXT NOT NULL,
  sequence_order INTEGER NOT NULL,
  wave_id TEXT NOT NULL REFERENCES combination_waves(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  risk_route TEXT NOT NULL CHECK (risk_route IN ('pro', 'std')),
  risk_score INTEGER NOT NULL,
  is_milestone_gate INTEGER NOT NULL DEFAULT 0 CHECK (is_milestone_gate IN (0, 1)),
  spec_json TEXT NOT NULL,
  rendered_non_blank_lines INTEGER NOT NULL,
  spec_sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'scouting', 'executing', 'done', 'halted_stop', 'blocked_escalated', 'skipped'
  )),
  attempts_count INTEGER NOT NULL DEFAULT 0,
  commit_sha TEXT,
  wip_snapshot_branch TEXT,
  proof_summary TEXT,
  scout_dossier_json TEXT,
  started_at INTEGER,
  completed_at INTEGER,
  UNIQUE(run_id, task_code),
  UNIQUE(run_id, sequence_order)
) STRICT;

CREATE TABLE IF NOT EXISTS combination_task_findings (
  task_id TEXT NOT NULL REFERENCES combination_tasks(id) ON DELETE CASCADE,
  finding_id TEXT NOT NULL REFERENCES audit_findings(id) ON DELETE CASCADE,
  resolution_kind TEXT NOT NULL CHECK (resolution_kind IN ('seam', 'local_defect')),
  PRIMARY KEY (task_id, finding_id)
) STRICT;

CREATE TABLE IF NOT EXISTS combination_execution_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES combination_tasks(id) ON DELETE SET NULL,
  wave_id TEXT REFERENCES combination_waves(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN (
    'integrator_worker', 'prep_scout', 'gate_auditor', 'coordinator', 'human_override'
  )),
  model_id TEXT NOT NULL,
  entry_kind TEXT NOT NULL CHECK (entry_kind IN (
    'task_complete', 'patch_applied', 'authority_override', 'wave_gate', 'reconcile_duplicate',
    'halt_stop', 'cloud_handoff', 'phase9_launch'
  )),
  base_head_sha TEXT NOT NULL,
  new_head_sha TEXT,
  branches_merged_json TEXT NOT NULL,
  patches_applied_json TEXT NOT NULL,
  findings_fixed_json TEXT NOT NULL,
  files_changed_json TEXT NOT NULL,
  commands_run_json TEXT NOT NULL,
  narrative_markdown TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS wave_gate_receipts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES combination_runs(id) ON DELETE CASCADE,
  wave_id TEXT NOT NULL REFERENCES combination_waves(id) ON DELETE CASCADE,
  execution_os TEXT NOT NULL CHECK (execution_os IN ('win32', 'linux', 'darwin')),
  verified_commit_sha TEXT NOT NULL,
  build_passed INTEGER NOT NULL CHECK (build_passed IN (0, 1)),
  typecheck_passed INTEGER NOT NULL CHECK (typecheck_passed IN (0, 1)),
  lint_passed INTEGER NOT NULL CHECK (lint_passed IN (0, 1)),
  lint_heap_mb INTEGER,
  schema_test_passed INTEGER NOT NULL CHECK (schema_test_passed IN (0, 1)),
  diagrams_check_passed INTEGER NOT NULL CHECK (diagrams_check_passed IN (0, 1)),
  product_executed INTEGER NOT NULL DEFAULT 0 CHECK (product_executed IN (0, 1)),
  suites_summary_json TEXT NOT NULL,
  deferred_os_assertions_json TEXT NOT NULL,
  working_tree_clean INTEGER NOT NULL CHECK (working_tree_clean IN (0, 1)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE VIEW IF NOT EXISTS combination_run_summary AS
SELECT
  r.id AS run_id,
  r.status,
  r.sizing_tier,
  r.integration_head_sha,
  (SELECT COUNT(*) FROM combination_inventory_units u WHERE u.run_id = r.id) AS unit_count,
  (SELECT COUNT(*) FROM combination_dirty_patches p WHERE p.run_id = r.id AND p.apply_status <> 'applied') AS pending_patches,
  (SELECT COUNT(*) FROM audit_findings f WHERE f.run_id = r.id AND f.status IN ('CONFIRMED','UNVERIFIED','BLOCKED')) AS open_findings,
  (SELECT COUNT(*) FROM combination_tasks t WHERE t.run_id = r.id AND t.status = 'done') AS tasks_done,
  (SELECT COUNT(*) FROM combination_tasks t WHERE t.run_id = r.id) AS tasks_total,
  (SELECT COUNT(*) FROM wave_gate_receipts g WHERE g.run_id = r.id AND json_array_length(g.deferred_os_assertions_json) > 0) AS gates_with_deferred_os_checks
FROM combination_runs r;
`;

export const GLOBAL_V4_SQL = `
CREATE TABLE IF NOT EXISTS combination_handoffs (
  run_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  remote_repo_url TEXT,
  handoff_branch TEXT NOT NULL,
  handoff_head_sha TEXT NOT NULL,
  last_integration_sha TEXT NOT NULL,
  next_task_code TEXT,
  deferred_os_checks_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_combination_handoffs_project
  ON combination_handoffs(project_id, updated_at DESC);
`;

const STATE_V6_TABLES = [
  "combination_runs",
  "combination_inventory_units",
  "combination_dirty_patches",
  "audit_chunks",
  "audit_findings",
  "combination_waves",
  "combination_tasks",
  "combination_task_findings",
  "combination_execution_log",
  "wave_gate_receipts",
] as const;

function assertObject(conn: SqliteConnection, type: "table" | "view", name: string): void {
  const row = conn
    .prepare("SELECT name FROM sqlite_master WHERE type = ? AND name = ?")
    .get(type, name);
  if (row === undefined) {
    throw new SchemaInvariantError(`${type} ${name} was not created`);
  }
}

export const stateV6Migration: MigrationDefinition = {
  kind: "additive",
  version: 7,
  name: STATE_V6_MIGRATION_NAME,
  targetDb: "state",
  apply(conn) {
    conn.exec(STATE_V6_SQL);
  },
  check(conn) {
    for (const table of STATE_V6_TABLES) {
      assertObject(conn, "table", table);
    }
    assertObject(conn, "view", "combination_run_summary");
  },
};

export const globalCombinationHandoffsMigration: MigrationDefinition = {
  kind: "additive",
  version: 4,
  name: GLOBAL_COMBINATION_HANDOFFS_MIGRATION_NAME,
  targetDb: "global",
  apply(conn) {
    conn.exec(GLOBAL_V4_SQL);
  },
  check(conn) {
    assertObject(conn, "table", "combination_handoffs");
  },
};
