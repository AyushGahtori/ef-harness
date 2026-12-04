import path from "node:path";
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
import { isDevResumeEnabled } from "./feature-flag.js";

export interface DevResumeResult {
  readonly resumed: boolean;
  readonly stage: ResumeStage;
  readonly skippedStages: readonly ResumeStage[];
  readonly message: string;
  readonly contextBundlePath?: string;
}

const INTERRUPTED_CODING = new Set(["CODING", "LEASED", "EXHAUSTED", "ESCALATED", "PARKED", "WAITING_INPUT"]);
const DONE_CODING = new Set(["MERGED_TO_FEATURE", "ACCEPTED", "SUPERSEDED", "CANCELLED"]);

export class DevResumeController {
  constructor(
    private readonly projectRuntime: ProjectRuntimeManager,
    private readonly pipeline: PipelineOrchestrator,
    private readonly build: BuildCoordinator,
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
    if (!isDevResumeEnabled()) {
      return { resumed: false, stage: "discovery", skippedStages: [], message: "Dev resume is disabled." };
    }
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
