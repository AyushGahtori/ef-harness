import path from "node:path";
import { rewritePlanFiles } from "./rewrite-plan-files.js";
import type { BuildCoordinator } from "../execution/build-coordinator.js";
import type { PipelineOrchestrator } from "../pipeline/pipeline-orchestrator.js";
import type { ActiveProjectRuntime, ProjectRuntimeManager } from "../project/project-runtime.js";
import { buildDevContextBundle } from "./context-bundle.js";
import {
  clearCheckpoint,
  inspectResumeSummary,
  loadCheckpoint,
  type DevResumeSummary,
  type ResumeStage,
} from "./checkpoint-store.js";
import {
  analyzeProjectContinuation,
  type ContinuationAuditReport,
  type ContinuationStrategy,
} from "./continuation-analyzer.js";

export const META_CONTINUATION_CONTEXT = "continuation_reconciliation_context" as const;
export const META_CONTINUATION_AUDIT = "continuation_audit_last" as const;

export interface ConnectivityStatus {
  readonly online: boolean;
  readonly localOnly: boolean;
  readonly backendLabel: string;
}

export interface ResumeControllerHooks {
  readonly checkConnectivity?: () => Promise<ConnectivityStatus>;
  readonly onProgress?: (stage: string, text: string) => void;
}

export interface ProjectContinueResult {
  readonly ok: boolean;
  readonly started: boolean;
  readonly offline?: boolean;
  readonly strategy: ContinuationStrategy;
  readonly nextStage: ResumeStage;
  readonly audit: ContinuationAuditReport | null;
  readonly message: string;
}

export interface DevResumeResult {
  readonly resumed: boolean;
  readonly stage: ResumeStage;
  readonly skippedStages: readonly ResumeStage[];
  readonly message: string;
  readonly contextBundlePath?: string;
}

const INTERRUPTED_CODING = new Set(["CODING", "LEASED", "EXHAUSTED", "ESCALATED", "PARKED", "WAITING_INPUT"]);
const DONE_CODING = new Set(["MERGED_TO_FEATURE", "ACCEPTED", "SUPERSEDED", "CANCELLED"]);

export class ResumeController {
  constructor(
    private readonly projectRuntime: ProjectRuntimeManager,
    private readonly pipeline: PipelineOrchestrator,
    private readonly build: BuildCoordinator,
    private readonly hooks: ResumeControllerHooks = {},
  ) {}

  summary(inFlightActive = false): DevResumeSummary | null {
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) return null;
    return inspectResumeSummary(runtime, inFlightActive || this.pipeline.isRunning() || this.build.isRunning);
  }

  async resume(options: {
    readonly fromStage?: ResumeStage;
    readonly resetFromStage?: boolean;
    readonly freshArchitecture?: boolean;
    readonly useContextBundle?: boolean;
  } = {}): Promise<DevResumeResult> {
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) {
      return { resumed: false, stage: "discovery", skippedStages: [], message: "No active project." };
    }
    if (runtime.stateDb.mode === "readonly") {
      return { resumed: false, stage: "discovery", skippedStages: [], message: "Project database is still read-only. Retry the lock, then resume." };
    }
    if (this.pipeline.isRunning() || this.build.isRunning) {
      return { resumed: false, stage: "discovery", skippedStages: [], message: "A pipeline or build is already running." };
    }
    // "Continue" on a finished project would send it back to "plan ready". Redoing a named stage is still allowed.
    if (runtime.phase === "complete" && options.fromStage === undefined && !options.useContextBundle) {
      return { resumed: false, stage: "coding", skippedStages: [], message: "This project is already built. Tell EF in the chat what to change." };
    }
    const projectDataDir = path.dirname(runtime.stateDbPath);
    const loaded = loadCheckpoint(projectDataDir, runtime.workItemId);
    const summary = inspectResumeSummary(runtime, false);
    if (!loaded.ok && (loaded.reason === "corrupt" || loaded.reason === "schema_mismatch" || options.useContextBundle)) {
      const bundle = buildDevContextBundle(this.bundleRuntime(runtime), null);
      const outcome = await this.pipeline.resumeFromCheckpoint({
        useCheckpoints: false,
        fromStage: options.fromStage ?? "spec_expansion",
        contextBundleInjection: bundle.markdown,
      });
      return {
        resumed: outcome.status === "plan_preview" || outcome.status === "reopen_discovery",
        stage: options.fromStage ?? "spec_expansion",
        skippedStages: [],
        message: "Checkpoint could not be loaded. Resumed with a redacted context bundle.",
        contextBundlePath: bundle.filePath,
      };
    }
    const stage = options.fromStage ?? summary.nextStage;
    const reset = options.resetFromStage === true && options.fromStage !== undefined;
    if (options.useContextBundle && loaded.ok) {
      const bundle = buildDevContextBundle(this.bundleRuntime(runtime), loaded.checkpoint);
      await this.pipeline.resumeFromCheckpoint({
        useCheckpoints: true,
        ...(reset ? { fromStage: options.fromStage, resetFromStage: true } : {}),
        useArchitectureDraftRepair: options.freshArchitecture !== true,
        contextBundleInjection: bundle.markdown,
      });
      return {
        resumed: true,
        stage,
        skippedStages: summary.completedStages,
        message: "Resumed with the context bundle injected.",
        contextBundlePath: bundle.filePath,
      };
    }
    if (stage === "discovery") return this.resumeDiscovery(runtime);
    if (stage === "plan_preview") return this.resumePreview();
    if (stage === "coding") return this.resumeCoding(runtime);
    const outcome = await this.pipeline.resumeFromCheckpoint({
      useCheckpoints: true,
      ...(reset ? { fromStage: options.fromStage, resetFromStage: true } : {}),
      useArchitectureDraftRepair: options.freshArchitecture !== true,
    });
    return {
      resumed: true,
      stage,
      skippedStages: summary.completedStages.filter((item) => item !== stage),
      message: outcome.status === "plan_preview" ? "Resumed through plan preview." : `Resumed at ${stage} (${outcome.status}).`,
    };
  }

  exportBundle(): { filePath: string; markdown: string } {
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) return { filePath: "", markdown: "" };
    const loaded = loadCheckpoint(path.dirname(runtime.stateDbPath), runtime.workItemId);
    const bundle = buildDevContextBundle(this.bundleRuntime(runtime), loaded.ok ? loaded.checkpoint : null);
    return { filePath: bundle.filePath, markdown: bundle.markdown };
  }

  clear(fromStage?: ResumeStage): void {
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) return;
    clearCheckpoint(path.dirname(runtime.stateDbPath), runtime.workItemId, fromStage);
  }

  /** Fast, zero-token continuation audit across architecture, planning, and workspace code. */
  auditContinuation(): ContinuationAuditReport | null {
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) return null;
    return analyzeProjectContinuation({
      projectId: runtime.projectId,
      workItemId: runtime.workItemId,
      title: runtime.title,
      phase: runtime.phase,
      workspaceDir: runtime.workspaceDir,
      stateDbPath: runtime.stateDbPath,
      stateDb: runtime.stateDb,
    });
  }

  /**
   * Intelligent project continuation entry point ("Continue this project"):
   * 1. Runs token-efficient zero-LLM audit of architecture, plan, tasks, and workspace code.
   * 2. Persists a compact (<2.5 KB) reconciliation brief in `state.db` so downstream architecture,
   *    planning, and chat agents know exact percentages, code<->architecture mappings, and gaps.
   * 3. Automatically routes to the minimal missing stage:
   *    - 0% architecture -> runs full architecture + planning (or discovery if no decisions yet)
   *    - 1-99% partial architecture / unmapped code -> maps code<->architecture and finishes ONLY missing gaps
   *    - 100% architecture + <100% planning -> reuses locked architecture and finishes missing feature plans/tasks
   *    - 100% architecture + 100% planning + <100% code -> restores context & resets interrupted tasks (never re-architects)
   *    - 100% across all -> restores context cleanly for follow-up requests
   */
  async continueProject(options: {
    readonly execute?: boolean;
    readonly autoStartBuild?: boolean;
  } = {}): Promise<ProjectContinueResult> {
    const runtime = this.projectRuntime.activeProject();
    if (!runtime) {
      return {
        ok: false,
        started: false,
        strategy: "full_architecture",
        nextStage: "discovery",
        audit: null,
        message: "No active project is open in this folder.",
      };
    }

    this.hooks.onProgress?.("architecture", `Auditing "${runtime.title}" workspace, architecture, plans, and code...`);
    const audit = this.auditContinuation()!;
    if (runtime.stateDb.mode !== "readonly") {
      try {
        runtime.stateDb.setMeta(META_CONTINUATION_CONTEXT, audit.contextBrief);
        runtime.stateDb.setMeta(META_CONTINUATION_AUDIT, JSON.stringify(audit));
      } catch {
        // Non-fatal if metadata write fails under contention
      }
    }

    const detailBullets: string[] = [
      `• Architecture: ${audit.architecturePct}% (${audit.stats.archFeatureNodes} features, ${audit.stats.archContractNodes} contracts, skeleton ${audit.stats.skeletonLocked ? "locked" : "unlocked"}, ARCHITECTURE.md ${audit.stats.hasArchitectureMd ? "present" : "missing"})`,
      `• Planning: ${audit.planningPct}% (${audit.stats.plannedFeatures} feature plans, ${audit.stats.plannedTasks} tasks, ${audit.stats.taskBriefsOnDisk} briefs on disk)`,
      `• Code mapping: ${audit.codePct}% (${audit.codeMapping.totalCodeFiles} source files — ${audit.codeMapping.existingPlannedFiles.length} mapped, ${audit.codeMapping.unmappedCodeFiles.length} unmapped, ${audit.codeMapping.missingPlannedFiles.length} planned remaining)`,
    ];
    if (audit.codeMapping.unmappedSubsystems.length > 0) {
      detailBullets.push(`• Unmapped code subsystems: ${audit.codeMapping.unmappedSubsystems.slice(0, 6).join(", ")}`);
    }
    if (audit.architectureGaps.length > 0) {
      detailBullets.push(`• Architecture gaps: ${audit.architectureGaps.join("; ")}`);
    }
    if (audit.planningGaps.length > 0) {
      detailBullets.push(`• Planning gaps: ${audit.planningGaps.join("; ")}`);
    }
    const auditReportBlock = detailBullets.join("\n");
    this.hooks.onProgress?.(
      audit.strategy === "continue_planning" ? "planning" : "architecture",
      `Audit complete: Architecture ${audit.architecturePct}% · Plan ${audit.planningPct}% · Code ${audit.codePct}% (${audit.codeMapping.existingPlannedFiles.length} mapped, ${audit.codeMapping.unmappedCodeFiles.length} unmapped).`,
    );

    const execute = options.execute !== false;
    if (this.pipeline.isRunning() || this.build.isRunning) {
      return {
        ok: true,
        started: false,
        strategy: audit.strategy,
        nextStage: this.build.isRunning ? "coding" : "planning",
        audit,
        message: `${audit.summaryLine}\n${auditReportBlock}\n\nA run is already in progress — context has been synced.`,
      };
    }

    if (!execute) {
      return {
        ok: true,
        started: false,
        strategy: audit.strategy,
        nextStage: audit.strategy === "continue_coding" || audit.strategy === "verify_and_maintain" ? "plan_preview" : "architecture",
        audit,
        message: `${audit.summaryLine}\n${auditReportBlock}`,
      };
    }

    // Connectivity preflight: local models (Ollama / LM Studio) work offline, but cloud providers cannot run without internet.
    if (this.hooks.checkConnectivity) {
      const conn = await this.hooks.checkConnectivity().catch(() => ({
        online: true,
        localOnly: false,
        backendLabel: "active provider",
      }));
      if (!conn.online && !conn.localOnly) {
        const offlineMsg = [
          `Offline detected: your active cloud model (${conn.backendLabel}) cannot be reached without an internet connection.`,
          `Reconnect to the internet, or switch to a local model (Ollama / LM Studio) in EF Center → Connections to work offline.`,
          ``,
          `Local workspace scan only (no cloud model called):`,
          auditReportBlock,
        ].join("\n");
        this.hooks.onProgress?.("architecture", `Paused: no internet connection for cloud model (${conn.backendLabel}).`);
        return {
          ok: false,
          started: false,
          offline: true,
          strategy: audit.strategy,
          nextStage: audit.strategy === "continue_coding" || audit.strategy === "verify_and_maintain" ? "plan_preview" : "architecture",
          audit,
          message: offlineMsg,
        };
      }
    }

    if (runtime.stateDb.mode === "readonly") {
      return {
        ok: false,
        started: false,
        strategy: audit.strategy,
        nextStage: "discovery",
        audit,
        message: `${audit.summaryLine} Project database is read-only right now; retry the lock to continue.`,
      };
    }

    // N7: write missing plan files again from the database. No model call and no cost.
    let restoredNote = "";
    if (!audit.stats.hasArchitectureMd || !audit.stats.hasMasterPlanMd) {
      try {
        const written = rewritePlanFiles({
          stateDb: runtime.stateDb,
          workspaceDir: runtime.workspaceDir,
          workItemId: runtime.workItemId,
        });
        if (written.length > 0) {
          restoredNote = `The plan files were missing. EF wrote ${String(written.length)} of them again. Nothing was redesigned.\n`;
        }
      } catch (error) {
        restoredNote = `The plan files are missing and could not be written again: ${errorText(error)}\n`;
      }
    }

    // Strategy 1 & 2: Missing (0%) or Partial (1-99% / unmapped code) architecture
    if (audit.strategy === "full_architecture" || audit.strategy === "complete_partial_architecture") {
      if (audit.stats.settledDecisions === 0) {
        healDiscoveryCache(runtime.stateDb);
        return {
          ok: true,
          started: false,
          strategy: audit.strategy,
          nextStage: "discovery",
          audit,
          message:
            audit.codeMapping.totalCodeFiles > 0
              ? `Loaded ${audit.codeMapping.totalCodeFiles} existing code file(s) across [${audit.codeMapping.unmappedSubsystems.slice(0, 5).join(", ")}] into context.\n${auditReportBlock}\n\nTell me what you want to build or change and I'll map the architecture to your code first.`
              : `Project context loaded.\n${auditReportBlock}\n\nTell me what you want to build so discovery can lock the decisions and architect it.`,
        };
      }
      const isPartial = audit.strategy === "complete_partial_architecture";
      const unmapped = audit.codeMapping.unmappedCodeFiles.length;
      this.hooks.onProgress?.(
        "architecture",
        isPartial
          ? `Continuing the architecture (${audit.architecturePct}% done), keeping your ${audit.stats.settledDecisions} answers...`
          : `Synthesizing full architecture from ${audit.stats.settledDecisions} settled decisions...`,
      );
      void this.pipeline
        .resumeFromCheckpoint({
          useCheckpoints: true,
          fromStage: "architecture",
          // An unfinished design keeps its last draft. A finished one is designed again only to take in
          // code it does not cover; the stage refuses a result that loses features.
          resetFromStage: !isPartial || audit.stats.skeletonLocked,
          useArchitectureDraftRepair: isPartial,
          contextBundleInjection: audit.contextBrief,
        })
        .catch((error: unknown) => {
          this.hooks.onProgress?.("architecture", `Could not continue the architecture: ${errorText(error)}`);
        });
      return {
        ok: true,
        started: true,
        strategy: audit.strategy,
        nextStage: "architecture",
        audit,
        message: isPartial
          ? audit.stats.skeletonLocked
            ? `${restoredNote}${String(unmapped)} code file(s) are not in the design yet. Designing again with them included; your current design is replaced only if nothing is lost.\n${auditReportBlock}`
            : `${restoredNote}The architecture is not finished (${audit.architecturePct}%). Continuing from the last draft.\n${auditReportBlock}`
          : `Architecture is missing (0%). Starting full architecture & planning from your ${audit.stats.settledDecisions} settled decisions${audit.codeMapping.totalCodeFiles > 0 ? ` and ${audit.codeMapping.totalCodeFiles} existing code files` : ""}.\n${auditReportBlock}`,
      };
    }

    // Strategy 3: Architecture 100%, Planning incomplete
    if (audit.strategy === "continue_planning") {
      this.hooks.onProgress?.(
        "planning",
        `Reusing locked architecture (100%) and finishing remaining feature plans (${audit.planningPct}% → 100%)...`,
      );
      void this.pipeline
        .resumeFromCheckpoint({
          useCheckpoints: true,
          fromStage: "planning",
          useArchitectureDraftRepair: true,
          contextBundleInjection: audit.contextBrief,
        })
        .catch((error: unknown) => {
          this.hooks.onProgress?.("planning", `Could not continue planning: ${errorText(error)}`);
        });
      return {
        ok: true,
        started: true,
        strategy: audit.strategy,
        nextStage: "planning",
        audit,
        message: `Architecture is complete (100%), planning is at ${audit.planningPct}%. Reusing locked architecture and finishing only the remaining feature plans & tasks.\n${restoredNote}${auditReportBlock}`,
      };
    }

    // Strategy 4: Architecture 100%, Planning 100%, Code < 100%
    if (audit.strategy === "continue_coding") {
      const reset = resetInterruptedTasks(runtime.stateDb);
      if (options.autoStartBuild === true || (runtime.phase === "building" && (reset.kept > 0 || reset.resetIds.length > 0))) {
        void this.build.resumeBuild(runtime).catch(() => undefined);
        return {
          ok: true,
          started: true,
          strategy: audit.strategy,
          nextStage: "coding",
          audit,
          message: `Architecture 100% · Plan 100% (${audit.stats.plannedTasks} tasks). Resuming coding build (kept ${reset.kept} done, reset ${reset.resetIds.length} interrupted).\n${auditReportBlock}`,
        };
      }
      this.projectRuntime.setPhase("plan_preview");
      return {
        ok: true,
        started: false,
        strategy: audit.strategy,
        nextStage: "plan_preview",
        audit,
        message: `Loaded "${runtime.title}" into context.\n${auditReportBlock}\n\nSay \`/build\` or press Resume to start coding, or tell me any changes you want first.`,
      };
    }

    // Strategy 5: 100% complete across architecture, planning, and code
    return {
      ok: true,
      started: false,
      strategy: audit.strategy,
      nextStage: "coding",
      audit,
      message: `Loaded "${runtime.title}" into context — ready for your next feature, change, or verification.\n${auditReportBlock}`,
    };
  }

  private resumeDiscovery(runtime: ActiveProjectRuntime): DevResumeResult {
    const healed = healDiscoveryCache(runtime.stateDb);
    return {
      resumed: true,
      stage: "discovery",
      skippedStages: [],
      message: healed.clearedHash
        ? "Kept settled discovery answers and cleared the empty critic cache."
        : "Kept settled discovery answers. Continue from the open question.",
    };
  }

  private resumePreview(): DevResumeResult {
    this.projectRuntime.setPhase("plan_preview");
    return {
      resumed: true,
      stage: "plan_preview",
      skippedStages: ["spec_expansion", "research", "architecture", "planning"],
      message: "Restored plan preview. Approve and start build when ready.",
    };
  }

  private resumeCoding(runtime: ActiveProjectRuntime): DevResumeResult {
    const reset = resetInterruptedTasks(runtime.stateDb);
    void this.build.resumeBuild(runtime).catch(() => undefined);
    return {
      resumed: true,
      stage: "coding",
      skippedStages: ["spec_expansion", "research", "architecture", "planning", "plan_preview"],
      message: `Kept ${reset.kept} finished tasks and reset ${reset.resetIds.length} interrupted task(s).`,
    };
  }

  private bundleRuntime(runtime: ActiveProjectRuntime) {
    return {
      projectId: runtime.projectId,
      workItemId: runtime.workItemId,
      title: runtime.title,
      phase: runtime.phase,
      stateDbPath: runtime.stateDbPath,
      stateDb: runtime.stateDb,
      turns: this.projectRuntime.listTurns().map((turn) => ({ role: turn.role, text: turn.text })),
    };
  }
}

export function healDiscoveryCache(stateDb: {
  getMeta: (key: string) => string | null;
  setMeta: (key: string, value: string) => void;
}): { clearedHash: boolean } {
  const questions = stateDb.getMeta("discovery_project_local_questions");
  const hash = stateDb.getMeta("discovery_project_critic_hash");
  const emptyQuestions = !questions || questions.trim() === "" || questions.trim() === "[]";
  if (hash && emptyQuestions) {
    stateDb.setMeta("discovery_project_critic_hash", "");
    return { clearedHash: true };
  }
  return { clearedHash: false };
}

export function resetInterruptedTasks(stateDb: {
  writer: {
    all: (sql: string) => readonly unknown[];
    run: (sql: string, params?: readonly string[]) => unknown;
  };
}): { kept: number; resetIds: string[] } {
  let rows: readonly Record<string, unknown>[] = [];
  try {
    rows = stateDb.writer.all("SELECT task, state FROM task_runtime") as readonly Record<string, unknown>[];
  } catch {
    return { kept: 0, resetIds: [] };
  }
  const resetIds: string[] = [];
  let kept = 0;
  for (const row of rows) {
    const task = typeof row.task === "string" ? row.task : "";
    const state = typeof row.state === "string" ? row.state : "";
    if (DONE_CODING.has(state)) {
      kept += 1;
      continue;
    }
    if (INTERRUPTED_CODING.has(state) && task.length > 0) resetIds.push(task);
  }
  for (const task of resetIds) {
    stateDb.writer.run("UPDATE task_runtime SET state = 'READY', holder_attempt = NULL WHERE task = ?", [task]);
  }
  return { kept, resetIds };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
