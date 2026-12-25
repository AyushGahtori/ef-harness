import fs from "node:fs";
import { APP_FILES } from "@ef-harness/planner";
import path from "node:path";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { readPersistedPlan } from "../pipeline/pipeline-plan-snapshot.js";
import { loadCheckpoint, type DevPipelineCheckpoint } from "./checkpoint-store.js";

/**
 * Token-efficient project continuation & reconciliation analyzer (0 LLM tokens).
 *
 * Inspects disk artifacts (`.ef-harness/plans`, workspace source tree), `state.db` graph/task tables,
 * and `dev-checkpoints` without dumping whole source files into prompts. Computes exact completion
 * percentages across Architecture, Planning, and Code, maps existing code <-> architecture/tasks,
 * identifies partial gaps (e.g. 80% architecture done / 20% missing, or code written without matching
 * architecture nodes), and produces a compact (<2.5 KB) reconciliation brief for downstream agents.
 */

export type ContinuationStrategy =
  | "full_architecture"
  | "complete_partial_architecture"
  | "continue_planning"
  | "continue_coding"
  | "verify_and_maintain";

export interface ContinuationCodeMapping {
  /** Planned task writeScope files that already exist on disk. */
  readonly existingPlannedFiles: readonly string[];
  /** Planned task writeScope files not yet created on disk. */
  readonly missingPlannedFiles: readonly string[];
  /** Non-test source files on disk that are not covered by any planned task writeScope. */
  readonly unmappedCodeFiles: readonly string[];
  /** Top-level/feature code directories inferred from unmapped code files (for architecture synthesis). */
  readonly unmappedSubsystems: readonly string[];
  /** Total source code files detected in workspace (excluding node_modules, .git, .ef-harness, .harness, dist). */
  readonly totalCodeFiles: number;
}

export interface ContinuationAuditReport {
  readonly schema: "continuation-audit@1";
  readonly projectId: string;
  readonly title: string;
  readonly workspaceDir: string;
  readonly phase: string;
  readonly architecturePct: number;
  readonly planningPct: number;
  readonly codePct: number;
  readonly strategy: ContinuationStrategy;
  readonly summaryLine: string;
  readonly architectureGaps: readonly string[];
  readonly planningGaps: readonly string[];
  readonly codeGaps: readonly string[];
  readonly stats: {
    readonly settledDecisions: number;
    readonly archFeatureNodes: number;
    readonly archContractNodes: number;
    readonly skeletonLocked: boolean;
    readonly hasArchitectureMd: boolean;
    readonly hasMasterPlanMd: boolean;
    readonly plannedFeatures: number;
    readonly featureFilesOnDisk: number;
    readonly plannedTasks: number;
    readonly taskBriefsOnDisk: number;
    readonly runtimeTasksTotal: number;
    readonly runtimeTasksDone: number;
    readonly runtimeTasksInterrupted: number;
  };
  readonly codeMapping: ContinuationCodeMapping;
  /** Compact, token-efficient markdown context brief (<2.5 KB) ready for backend prompts. */
  readonly contextBrief: string;
  readonly analyzedAt: number;
}

export interface ContinuationAuditInput {
  readonly projectId: string;
  readonly workItemId: string;
  readonly title: string;
  readonly phase: string;
  readonly workspaceDir: string;
  readonly stateDbPath: string;
  readonly stateDb: ActiveProjectRuntime["stateDb"];
}

const IGNORED_DIRS = new Set([
  ".git",
  ".ef-harness",
  ".harness",
  "node_modules",
  "dist",
  "dist-bundle",
  "build",
  ".next",
  ".turbo",
  ".cache",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "target",
]);

const CODE_FILE_EXT = /\.(tsx?|jsx?|mjs|cjs|py|go|rs|java|kt|cs|rb|php|swift|vue|svelte|sql|css|scss|html)$/i;
const TEST_OR_PLAN_HARNESS_PATH = /(^|\/)(features\/F-[^/]+\/journey\.test\.mjs|__tests__\/|tests?\/|.*\.test\.[^/]+$|.*\.spec\.[^/]+$)/i;
const DONE_TASK_STATES = new Set(["ACCEPTED", "MERGED_TO_FEATURE", "SUPERSEDED", "CANCELLED"]);
const INTERRUPTED_TASK_STATES = new Set(["CODING", "LEASED", "EXHAUSTED", "ESCALATED", "PARKED", "WAITING_INPUT"]);

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__GLOBSTAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__GLOBSTAR__/g, ".*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${escaped}$`, "i");
}

function normalizeRel(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

function listWorkspaceCodeFiles(workspaceDir: string, maxFiles = 600): string[] {
  if (!workspaceDir || !fs.existsSync(workspaceDir)) return [];
  const results: string[] = [];
  const queue: string[] = [""];
  while (queue.length > 0 && results.length < maxFiles) {
    const relDir = queue.shift()!;
    const absDir = relDir ? path.join(workspaceDir, relDir) : workspaceDir;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      const name = entry.name;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(name) || name.startsWith(".")) continue;
        queue.push(relDir ? `${relDir}/${name}` : name);
      } else if (entry.isFile()) {
        if (!CODE_FILE_EXT.test(name)) continue;
        const rel = relDir ? `${relDir}/${name}` : name;
        results.push(normalizeRel(rel));
      }
    }
  }
  return results.sort();
}

function countFilesInDir(dirPath: string, suffix?: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  try {
    return fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((e) => e.isFile() && (!suffix || e.name.toLowerCase().endsWith(suffix)))
      .length;
  } catch {
    return 0;
  }
}

function inferSubsystemFromPath(relPath: string): string {
  const parts = relPath.split("/").filter((p) => p.length > 0);
  if (parts.length >= 3 && (parts[0] === "src" || parts[0] === "app") && (parts[1] === "features" || parts[1] === "modules" || parts[1] === "pages" || parts[1] === "components" || parts[1] === "services")) {
    return `${parts[0]}/${parts[1]}/${parts[2]}`;
  }
  if (parts.length >= 2 && (parts[0] === "src" || parts[0] === "app" || parts[0] === "packages" || parts[0] === "apps")) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] ?? "root";
}

function safeJson(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readNodeCounts(stateDb: ActiveProjectRuntime["stateDb"]): {
  settledDecisions: number;
  archFeatureNodes: number;
  archContractNodes: number;
  archFeatureIds: string[];
} {
  let rows: readonly Record<string, unknown>[] = [];
  try {
    rows = stateDb.writer.all("SELECT id, kind, fields FROM nodes") as readonly Record<string, unknown>[];
  } catch {
    return { settledDecisions: 0, archFeatureNodes: 0, archContractNodes: 0, archFeatureIds: [] };
  }
  let settledDecisions = 0;
  let archFeatureNodes = 0;
  let archContractNodes = 0;
  const archFeatureIds: string[] = [];
  for (const row of rows) {
    const id = typeof row.id === "string" ? row.id : "";
    const kind = typeof row.kind === "string" ? row.kind : "";
    const fields = safeJson(row.fields);
    if (fields?.status === "settled") settledDecisions += 1;
    // Exclude synthetic root work-item placeholder (`feature.wi_*`) and deterministic `phase0-foundation`
    // so planned feature counts compare strictly against real architecture features.
    const isSyntheticFeature = id === "phase0-foundation" || id.startsWith("feature.wi_");
    if (!isSyntheticFeature && (fields?.arch_role === "feature" || (kind === "feature" && id.startsWith("F-")))) {
      archFeatureNodes += 1;
      if (id) archFeatureIds.push(id);
    }
    if (kind === "contract" || fields?.arch_role === "contract" || kind === "entity" || fields?.arch_role === "entity") {
      archContractNodes += 1;
    }
  }
  return { settledDecisions, archFeatureNodes, archContractNodes, archFeatureIds };
}

function readTaskRuntimeStats(stateDb: ActiveProjectRuntime["stateDb"]): {
  total: number;
  done: number;
  interrupted: number;
  doneIds: Set<string>;
} {
  let rows: readonly Record<string, unknown>[] = [];
  try {
    rows = stateDb.writer.all("SELECT task, state FROM task_runtime") as readonly Record<string, unknown>[];
  } catch {
    return { total: 0, done: 0, interrupted: 0, doneIds: new Set() };
  }
  let done = 0;
  let interrupted = 0;
  const doneIds = new Set<string>();
  for (const row of rows) {
    const task = typeof row.task === "string" ? row.task : "";
    const state = typeof row.state === "string" ? row.state : "";
    if (DONE_TASK_STATES.has(state)) {
      done += 1;
      if (task) doneIds.add(task);
    } else if (INTERRUPTED_TASK_STATES.has(state)) {
      interrupted += 1;
    }
  }
  return { total: rows.length, done, interrupted, doneIds };
}

export function analyzeProjectContinuation(input: ContinuationAuditInput): ContinuationAuditReport {
  const now = Date.now();
  const plansDir = path.join(input.workspaceDir, ".ef-harness", "plans");
  const hasArchitectureMd = fs.existsSync(path.join(plansDir, "ARCHITECTURE.md"));
  const hasMasterPlanMd = fs.existsSync(path.join(plansDir, "master-plan.md"));
  const featureFilesOnDisk = countFilesInDir(path.join(plansDir, "features"), ".json");
  const taskBriefsOnDisk = countFilesInDir(path.join(plansDir, "tasks"), ".md");

  const nodeCounts = readNodeCounts(input.stateDb);
  const skeletonLocked = input.stateDb.getMeta("skeleton_locked") === "true";
  const persistedPlan = readPersistedPlan(input.stateDb);
  const runtimeStats = readTaskRuntimeStats(input.stateDb);

  let checkpoint: DevPipelineCheckpoint | null = null;
  try {
    const loaded = loadCheckpoint(path.dirname(input.stateDbPath), input.workItemId);
    if (loaded.ok) checkpoint = loaded.checkpoint;
  } catch {
    checkpoint = null;
  }

  const archCheckpointAccepted = checkpoint?.stages.architecture?.accepted ?? null;
  const expectedArchFeatures = Math.max(
    nodeCounts.archFeatureNodes,
    archCheckpointAccepted?.lockedSkeleton.featureIds.length ?? 0,
    persistedPlan.features.length,
  );
  const cachedPlannedFeatures = Object.keys(checkpoint?.stages.planning?.completedFeatures ?? {}).length;
  const plannedFeatures = Math.max(persistedPlan.features.length, cachedPlannedFeatures, featureFilesOnDisk);
  const plannedTasks = Math.max(persistedPlan.tasks.length, runtimeStats.total);

  // Map existing code files on disk against planned task writeScopes
  const allCodeFiles = listWorkspaceCodeFiles(input.workspaceDir);
  // EF writes the start script itself: it is no work of the plan.
  const realCodeFiles = allCodeFiles.filter((f) => !TEST_OR_PLAN_HARNESS_PATH.test(f) && !APP_FILES.includes(f));

  const plannedScopeFiles = new Set<string>();
  const plannedScopeGlobs: RegExp[] = [];
  for (const task of persistedPlan.tasks) {
    for (const scope of task.writeScope) {
      const cleaned = normalizeRel(scope);
      // Ignore hash routes (e.g. `#/about`) when comparing concrete file paths
      if (!cleaned || cleaned.startsWith("#")) continue;
      if (cleaned.includes("*") || cleaned.includes("?")) {
        plannedScopeGlobs.push(globToRegex(cleaned));
      } else {
        plannedScopeFiles.add(cleaned);
      }
    }
  }

  const allCodeSet = new Set(allCodeFiles.map((f) => f.toLowerCase()));
  const existingPlannedFiles: string[] = [];
  const missingPlannedFiles: string[] = [];
  // EF's own setup writes what its setup tasks need. A plan saved by an earlier version also lists files the setup no
  // longer writes: nobody has to write those.
  const setupOnly = new Set(persistedPlan.tasks.filter((task) => task.band === "phase0").flatMap((task) => task.writeScope.map(normalizeRel)));
  for (const task of persistedPlan.tasks.filter((task) => task.band !== "phase0")) for (const scope of task.writeScope) setupOnly.delete(normalizeRel(scope));
  for (const file of plannedScopeFiles) {
    if (allCodeSet.has(file.toLowerCase()) || fs.existsSync(path.join(input.workspaceDir, file))) {
      existingPlannedFiles.push(file);
    } else if (!setupOnly.has(file)) {
      missingPlannedFiles.push(file);
    }
  }

  const plannedLowerSet = new Set([...plannedScopeFiles].map((f) => f.toLowerCase()));
  const isPlannedFile = (file: string): boolean =>
    plannedLowerSet.has(file.toLowerCase()) || plannedScopeGlobs.some((re) => re.test(file));
  const unmappedCodeFiles = realCodeFiles.filter((f) => !isPlannedFile(f));
  // Also count glob-matched existing code files toward existingPlannedFiles for accurate mapping visibility
  for (const file of realCodeFiles) {
    if (!plannedLowerSet.has(file.toLowerCase()) && plannedScopeGlobs.some((re) => re.test(file))) {
      existingPlannedFiles.push(file);
    }
  }
  const unmappedSubsystemSet = new Set<string>();
  for (const file of unmappedCodeFiles) {
    unmappedSubsystemSet.add(inferSubsystemFromPath(file));
  }
  const unmappedSubsystems = [...unmappedSubsystemSet].sort().slice(0, 16);

  // 1. Architecture coverage score & exact gaps
  const architectureGaps: string[] = [];
  let archScore = 0;
  // From the database only: a deleted or moved plan file is a missing export, never missing work (N7).
  if (nodeCounts.archFeatureNodes > 0 || archCheckpointAccepted !== null) archScore += 30;
  else architectureGaps.push("No architecture feature graph nodes synthesized yet.");

  if (skeletonLocked) archScore += 50;
  else architectureGaps.push("Architecture skeleton is not locked yet (may still be partial or failed consistency gate).");

  if (nodeCounts.archContractNodes > 0 || skeletonLocked) archScore += 10;
  else architectureGaps.push("No architecture contracts/entities recorded in graph.");

  if (archScore === 0) {
    if (realCodeFiles.length > 0) {
      architectureGaps.push(
        `Found ${realCodeFiles.length} existing code file(s) across [${unmappedSubsystems.slice(0, 6).join(", ")}] with no architecture mapping yet.`,
      );
    }
  } else if (unmappedSubsystems.length === 0 || plannedScopeFiles.size === 0) {
    archScore += 10;
  } else {
    // Existing code on disk has subsystems not mapped into the current architecture/plan!
    const unmappedPenalty = Math.min(25, unmappedSubsystems.length * 8);
    archScore = Math.max(10, Math.min(90, archScore + 10 - unmappedPenalty));
    architectureGaps.push(
      `${unmappedCodeFiles.length} code file(s) in [${unmappedSubsystems.slice(0, 6).join(", ")}] are not mapped to architecture/plan yet — map code to architecture before finishing remaining slices.`,
    );
  }
  const architecturePct = Math.max(0, Math.min(100, Math.round(archScore)));

  // 2. Planning coverage score & exact gaps
  const planningGaps: string[] = [];
  let planningPct = 0;
  if (expectedArchFeatures === 0 && plannedTasks === 0) {
    planningPct = 0;
    planningGaps.push("No features or implementation tasks have been planned yet.");
  } else {
    let pScore = 0;
    const featureRatio =
      expectedArchFeatures > 0 ? Math.min(1, plannedFeatures / expectedArchFeatures) : plannedFeatures > 0 ? 1 : 0;
    pScore += featureRatio * 40;
    if (expectedArchFeatures > 0 && plannedFeatures < expectedArchFeatures) {
      planningGaps.push(`Only ${plannedFeatures}/${expectedArchFeatures} architecture features have plans.`);
    }
    const planReady = persistedPlan.status === "ready";
    if (planReady || hasMasterPlanMd) pScore += 20;
    else planningGaps.push("Missing finalized `master-plan.md` / ready plan snapshot.");

    if (plannedTasks > 0) {
      pScore += 20;
      // A ready plan in the database has its task briefs there; the files are only an export of them.
      const briefRatio = planReady ? 1 : Math.min(1, taskBriefsOnDisk / plannedTasks);
      pScore += briefRatio * 20;
      if (briefRatio < 1) {
        planningGaps.push(`Task briefs on disk: ${taskBriefsOnDisk}/${plannedTasks} (${plannedTasks - taskBriefsOnDisk} missing).`);
      }
    } else {
      planningGaps.push("No runnable tasks generated yet.");
    }
    if (runtimeStats.total === 0 && plannedTasks > 0) {
      planningGaps.push("Tasks are planned but not yet seeded into `task_runtime`.");
    }
    planningPct = Math.max(0, Math.min(100, Math.round(pScore)));
  }

  // 3. Code coverage score & exact gaps
  const codeGaps: string[] = [];
  let codePct = 0;
  if (runtimeStats.total > 0) {
    const taskDoneRatio = runtimeStats.done / runtimeStats.total;
    const fileRatio = plannedScopeFiles.size > 0 ? existingPlannedFiles.length / plannedScopeFiles.size : 0;
    codePct = Math.round(Math.max(taskDoneRatio, fileRatio * 0.85) * 100);
    if (runtimeStats.done < runtimeStats.total) {
      codeGaps.push(
        `${runtimeStats.done}/${runtimeStats.total} tasks completed${runtimeStats.interrupted > 0 ? ` (${runtimeStats.interrupted} interrupted — will reset to READY)` : ""}.`,
      );
    }
    if (missingPlannedFiles.length > 0) {
      codeGaps.push(`${missingPlannedFiles.length} planned source file(s) not written yet.`);
    }
  } else if (plannedScopeFiles.size > 0) {
    codePct = Math.round((existingPlannedFiles.length / plannedScopeFiles.size) * 100);
    if (missingPlannedFiles.length > 0) {
      codeGaps.push(`${existingPlannedFiles.length}/${plannedScopeFiles.size} planned files exist on disk.`);
    }
  } else if (realCodeFiles.length > 0) {
    codePct = 50;
    codeGaps.push(`${realCodeFiles.length} existing code file(s) found on disk awaiting architecture-to-code mapping.`);
  }
  codePct = Math.max(0, Math.min(100, codePct));

  // 4. Deterministic continuation strategy
  let strategy: ContinuationStrategy;
  if (architecturePct === 0) {
    strategy = "full_architecture";
  } else if (architecturePct < 100) {
    strategy = "complete_partial_architecture";
  } else if (planningPct < 100) {
    strategy = "continue_planning";
  } else if (codePct < 100) {
    strategy = "continue_coding";
  } else {
    strategy = "verify_and_maintain";
  }

  const actionLabel: Record<ContinuationStrategy, string> = {
    full_architecture: "Map existing files (if any) and generate full architecture + plan",
    complete_partial_architecture:
      "Map existing code <-> architecture, preserve completed parts, and complete missing architecture/plan gaps",
    continue_planning: "Reuse locked architecture and finish remaining feature plans/tasks",
    continue_coding: "Reuse architecture & plan and continue building remaining tasks",
    verify_and_maintain: "All architecture, plan, and planned code are in place — ready for verification or new changes",
  };

  const summaryLine =
    `Architecture ${architecturePct}% · Plan ${planningPct}% (${plannedTasks} tasks) · Code ${codePct}% (${runtimeStats.done}/${runtimeStats.total || plannedTasks} done) — Next: ${actionLabel[strategy]}.`;

  // 5. Compact token-efficient context brief (<2.5 KB) injected into architecture/planning/chat
  const briefLines: string[] = [
    `# Project Continuation Audit: ${input.title}`,
    `- Status: Architecture ${architecturePct}% | Planning ${planningPct}% | Code ${codePct}% | Strategy: ${strategy}`,
    `- Settled decisions: ${nodeCounts.settledDecisions} | Skeleton locked: ${skeletonLocked} | ARCHITECTURE.md: ${hasArchitectureMd} | master-plan.md: ${hasMasterPlanMd}`,
    `- Features: ${plannedFeatures}/${expectedArchFeatures || plannedFeatures} planned (${featureFilesOnDisk} files) | Tasks: ${plannedTasks} (${taskBriefsOnDisk} briefs, ${runtimeStats.done}/${runtimeStats.total} runtime done)`,
    `- Code on disk: ${realCodeFiles.length} source files (${existingPlannedFiles.length} matched to plan, ${missingPlannedFiles.length} planned not yet written, ${unmappedCodeFiles.length} unmapped)`,
  ];
  if (unmappedSubsystems.length > 0) {
    briefLines.push(`- Unmapped code subsystems (map to architecture FIRST before adding new code): ${unmappedSubsystems.join(", ")}`);
  }
  if (existingPlannedFiles.length > 0) {
    briefLines.push(`- Already implemented planned files (preserve): ${existingPlannedFiles.slice(0, 12).join(", ")}${existingPlannedFiles.length > 12 ? ` (+${existingPlannedFiles.length - 12} more)` : ""}`);
  }
  if (architectureGaps.length > 0) {
    briefLines.push(`- Architecture gaps to close: ${architectureGaps.join(" | ")}`);
  }
  if (planningGaps.length > 0) {
    briefLines.push(`- Planning gaps to close: ${planningGaps.join(" | ")}`);
  }
  if (codeGaps.length > 0) {
    briefLines.push(`- Coding gaps remaining: ${codeGaps.join(" | ")}`);
  }
  briefLines.push(
    `- Continuation rule: Preserve all already-complete decisions, architecture, plans, and verified code. Map any unmapped code to architecture first, complete only missing architecture/plan slices, then finish remaining code.`,
  );

  const contextBrief = briefLines.join("\n").slice(0, 2_500);

  return {
    schema: "continuation-audit@1",
    projectId: input.projectId,
    title: input.title,
    workspaceDir: input.workspaceDir,
    phase: input.phase,
    architecturePct,
    planningPct,
    codePct,
    strategy,
    summaryLine,
    architectureGaps,
    planningGaps,
    codeGaps,
    stats: {
      settledDecisions: nodeCounts.settledDecisions,
      archFeatureNodes: nodeCounts.archFeatureNodes,
      archContractNodes: nodeCounts.archContractNodes,
      skeletonLocked,
      hasArchitectureMd,
      hasMasterPlanMd,
      plannedFeatures,
      featureFilesOnDisk,
      plannedTasks,
      taskBriefsOnDisk,
      runtimeTasksTotal: runtimeStats.total,
      runtimeTasksDone: runtimeStats.done,
      runtimeTasksInterrupted: runtimeStats.interrupted,
    },
    codeMapping: {
      existingPlannedFiles: existingPlannedFiles.slice(0, 100),
      missingPlannedFiles: missingPlannedFiles.slice(0, 100),
      unmappedCodeFiles: unmappedCodeFiles.slice(0, 100),
      unmappedSubsystems,
      totalCodeFiles: realCodeFiles.length,
    },
    contextBrief,
    analyzedAt: now,
  };
}
