import fs from "node:fs";
import path from "node:path";

/**
 * In-memory live activity for the pre-coding and coding timeline.
 * High-frequency thinking deltas stay out of SQLite; only the buffer and an
 * ephemeral broadcast see them. Milestone events may be persisted by the daemon.
 */

export const THINKING_DELTA_CHAR_FLUSH = 80;
export const THINKING_DELTA_INTERVAL_MS = 120;
export const THINKING_TEXT_CAP = 262_144;
export const THINKING_BLOCK_CAP = 50;
export const SNAPSHOT_THINKING_TOTAL_CHAR_BUDGET = 160_000;
export const CREATED_FILE_CAP = 200;

export const LIVE_PIPELINE_STAGES = [
  "discovery",
  "spec_expansion",
  "research",
  "architecture",
  "planning",
  "coding",
] as const;

export type LivePipelineStage = (typeof LIVE_PIPELINE_STAGES)[number];

export type LiveThinkingStage = LivePipelineStage | "audit" | "chat";

export type LiveFileKind = "spec" | "research" | "architecture" | "feature" | "task" | "plan" | "code";

export type LiveStageStatus = "pending" | "running" | "completed" | "failed";

export interface LiveThinkingStarted {
  readonly callId: string;
  readonly projectId: string;
  readonly stage: LiveThinkingStage;
  readonly role: string;
  readonly feature: string | null;
  readonly label: string;
  readonly model: string;
  readonly reasoningEffort: string;
  readonly startedAt: number;
}

export interface LiveThinkingDelta {
  readonly callId: string;
  readonly projectId: string;
  readonly stage: LiveThinkingStage;
  readonly textDelta: string;
  readonly elapsedMs: number;
  readonly outputChars?: number;
  /** Redacted streamed answer text since the previous delta: shown as the draft for providers without reasoning. */
  readonly outputDelta?: string;
  /** True for JSON/schema calls: their output is raw JSON and must not be shown as thinking. */
  readonly structured?: boolean;
  /** Retry attempt of this call (0-based); a retry under the same callId gets a fresh display verdict. */
  readonly attempt?: number;
}

export interface LiveThinkingCompleted {
  readonly callId: string;
  readonly label?: string;
  readonly projectId: string;
  readonly stage: LiveThinkingStage;
  readonly role: string;
  readonly feature: string | null;
  readonly model: string;
  readonly reasoningEffort: string;
  readonly elapsedMs: number;
  readonly reasoningTokens: number;
  readonly outputTokens: number;
  readonly status: "completed" | "failed";
  readonly errorMessage?: string;
}

export interface LiveFileCreated {
  readonly projectId: string;
  readonly stage: LiveThinkingStage;
  readonly kind: LiveFileKind;
  readonly filePath: string;
  readonly relativePath: string;
  readonly label: string;
  readonly createdAt: number;
}

export type LiveActivityEvent =
  | { readonly type: "model.thinking.started"; readonly payload: LiveThinkingStarted }
  | { readonly type: "model.thinking.delta"; readonly payload: LiveThinkingDelta }
  | { readonly type: "model.thinking.completed"; readonly payload: LiveThinkingCompleted }
  | { readonly type: "artifact.file_created"; readonly payload: LiveFileCreated }
  | { readonly type: "model.answer.checked"; readonly payload: LiveAnswerChecked };

/** What became of a model's answer once it was checked. */
export interface LiveAnswerChecked {
  readonly projectId: string;
  readonly stage: string;
  readonly label: string;
  readonly accepted: boolean;
  readonly problemCount: number;
  readonly firstProblems: readonly string[];
}

/** One finished try of a stage that was run again. */
export interface LiveStageTry {
  readonly status: LiveStageStatus;
  readonly startedAt: number | null;
  readonly completedAt: number | null;
  readonly elapsedMs: number | null;
}

export interface LiveStageState {
  /** 1 on the first try; absent means 1. */
  readonly attempt?: number;
  readonly earlier?: readonly LiveStageTry[];
  readonly stage: LivePipelineStage;
  readonly status: LiveStageStatus;
  readonly startedAt: number | null;
  readonly completedAt: number | null;
  readonly elapsedMs: number | null;
}

export interface LiveThinkingBlock {
  readonly callId: string;
  readonly projectId: string;
  readonly stage: LiveThinkingStage;
  readonly role: string;
  readonly feature: string | null;
  readonly label: string;
  readonly model: string;
  readonly reasoningEffort: string;
  readonly status: "thinking" | "completed" | "failed";
  readonly startedAt: number;
  readonly elapsedMs: number;
  readonly reasoningText: string;
  readonly reasoningTokens: number;
  readonly outputTokens: number;
  readonly outputChars?: number;
  readonly errorMessage?: string;
}

export interface LiveCreatedFile {
  readonly projectId: string;
  readonly stage: LiveThinkingStage;
  readonly kind: LiveFileKind;
  readonly filePath: string;
  readonly relativePath: string;
  readonly label: string;
  readonly createdAt: number;
}

export interface LiveActivitySnapshot {
  readonly projectId: string;
  readonly stages: readonly LiveStageState[];
  readonly thinkingBlocks: readonly LiveThinkingBlock[];
  readonly createdFiles: readonly LiveCreatedFile[];
  readonly totalElapsedMs: number;
  readonly isRunning: boolean;
}

export interface LiveActivityDispatch {
  readonly event: LiveActivityEvent;
  readonly opts?: { readonly ephemeral?: boolean };
  readonly projectMode: "readwrite" | "readonly";
  readonly buffer: LiveActivityBuffer;
  readonly persist: (event: { readonly type: string; readonly payload: Record<string, unknown> }) => void;
  readonly broadcast: (event: { readonly type: string; readonly payload: Record<string, unknown> }) => void;
}

interface MutableStage {
  attempt?: number;
  earlier?: readonly LiveStageTry[];
  stage: LivePipelineStage;
  status: LiveStageStatus;
  startedAt: number | null;
  completedAt: number | null;
  elapsedMs: number | null;
}

interface MutableBlock {
  callId: string;
  projectId: string;
  stage: LiveThinkingStage;
  role: string;
  feature: string | null;
  label: string;
  model: string;
  reasoningEffort: string;
  status: "thinking" | "completed" | "failed";
  startedAt: number;
  elapsedMs: number;
  reasoningText: string;
  reasoningTokens: number;
  outputTokens: number;
  outputChars?: number;
  errorMessage?: string;
}

interface ProjectActivity {
  stages: MutableStage[];
  thinkingBlocks: MutableBlock[];
  createdFiles: LiveCreatedFile[];
}

const THINKING_STAGES = new Set<string>([...LIVE_PIPELINE_STAGES, "audit", "chat"]);

export function isLiveThinkingStage(value: string): value is LiveThinkingStage {
  return THINKING_STAGES.has(value);
}

export function isLivePipelineStage(value: string): value is LivePipelineStage {
  return (LIVE_PIPELINE_STAGES as readonly string[]).includes(value);
}

export function inferLiveThinkingStage(input: {
  readonly stage?: LiveThinkingStage;
  readonly taskProfile?: { readonly kind?: string };
}): LiveThinkingStage {
  if (input.stage && isLiveThinkingStage(input.stage)) return input.stage;
  const kind = input.taskProfile?.kind ?? "";
  if (kind === "discovery" || kind.startsWith("discovery_") || kind.startsWith("discovery")) return "discovery";
  switch (kind) {
    case "spec_expansion":
      return "spec_expansion";
    case "research":
      return "research";
    case "architecture":
      return "architecture";
    case "planning":
      return "planning";
    case "worker_code":
    case "ci_repair":
      return "coding";
    case "final_audit":
      return "audit";
    case "chat":
      return "chat";
    default:
      return "chat";
  }
}

export function describePlanArtifact(relativePath: string): {
  readonly kind: LiveFileKind;
  readonly stage: LiveThinkingStage;
  readonly label: string;
} {
  const normalized = relativePath.replaceAll("\\", "/");
  const base = normalized.split("/").pop() ?? normalized;
  const stem = base.replace(/\.[^.]+$/, "");
  const lower = normalized.toLowerCase();
  if (base === "ARCHITECTURE.md") return { kind: "architecture", stage: "architecture", label: "System Architecture" };
  if (base === "schema.sql") return { kind: "architecture", stage: "architecture", label: "Database Schema (SQL)" };
  if (base === "IMPLEMENTATION_TASKS.md") return { kind: "task", stage: "planning", label: "Master Implementation Tasks" };
  if (base === "DECISIONS.md") return { kind: "spec", stage: "spec_expansion", label: "Settled Decisions" };
  if (base === "master-plan.md") return { kind: "plan", stage: "planning", label: "Master Plan" };
  if (lower.includes("/diagrams/") && base.endsWith(".mmd")) return { kind: "architecture", stage: "architecture", label: `Diagram: ${stem}` };
  if (lower.includes("dependency-graph")) return { kind: "plan", stage: "planning", label: "Dependency Graph" };
  if (lower.includes("traceability")) return { kind: "plan", stage: "planning", label: "Traceability Report" };
  if (base === "tasks.md" || base === "tasks.json") return { kind: "task", stage: "planning", label: "Task Graph" };
  // One file per task under tasks/ (NNN-<slug>.md): each is labelled with its own stem.
  if (lower.includes("/tasks/") || lower.startsWith("tasks/")) {
    return { kind: "task", stage: "planning", label: `Implementation Task ${stem}` };
  }
  if (lower.includes("architecture") || lower.endsWith(".mmd")) {
    return { kind: "architecture", stage: "architecture", label: lower.endsWith(".mmd") ? "Architecture Diagram" : "Architecture" };
  }
  if (lower.includes("/features/") || lower.startsWith("features/")) {
    return { kind: "feature", stage: "planning", label: `Feature Plan: ${stem}` };
  }
  if (lower.includes("spec")) return { kind: "spec", stage: "spec_expansion", label: "Spec" };
  if (lower.includes("research")) return { kind: "research", stage: "research", label: "Research" };
  if (lower.includes("plan")) return { kind: "plan", stage: "planning", label: stem || "Plan" };
  return { kind: "plan", stage: "planning", label: stem || "Plan" };
}

export function activityEventPayload(event: LiveActivityEvent): Record<string, unknown> {
  return { ...event.payload };
}

/**
 * Applies the event to the reconnect buffer, then either persists a milestone or
 * broadcasts a delta. Thinking deltas are never persisted, even in readwrite mode.
 */
export function dispatchLiveActivity(input: LiveActivityDispatch): void {
  input.buffer.applyEvent(input.event);
  const item = { type: input.event.type, payload: activityEventPayload(input.event) };
  const ephemeral =
    input.opts?.ephemeral === true ||
    input.event.type === "model.thinking.delta" ||
    input.projectMode !== "readwrite";
  if (ephemeral) input.broadcast(item);
  else input.persist(item);
}

function snapshotThinkingBlocks(blocks: readonly LiveThinkingBlock[]): LiveThinkingBlock[] {
  const completedIds = blocks.filter((block) => block.status !== "thinking").map((block) => block.callId);
  const recent = new Set(completedIds.slice(-6));
  let budget = SNAPSHOT_THINKING_TOTAL_CHAR_BUDGET;
  const textById = new Map<string, string>();
  for (const block of [...blocks].reverse()) {
    const cap = Math.min(
      budget,
      block.status === "thinking" ? 32_000 : recent.has(block.callId) ? 8_000 : 2_000,
    );
    let text = block.reasoningText;
    if (text.length > cap) {
      const tail = text.slice(-Math.max(0, cap));
      text = block.status === "thinking" || cap === 0 ? tail : `… [earlier thinking trimmed for snapshot] …\n${tail}`.slice(-cap);
    }
    budget = Math.max(0, budget - text.length);
    textById.set(block.callId, text);
  }
  return blocks.map((block) => ({ ...block, reasoningText: textById.get(block.callId) ?? "" }));
}

function blankStages(): MutableStage[] {
  return LIVE_PIPELINE_STAGES.map((stage) => ({
    stage,
    status: "pending",
    startedAt: null,
    completedAt: null,
    elapsedMs: null,
  }));
}

/** The timeline grows with every step: it stays out of the person's history, unlike the plan files beside it. */
function ignoreTimeline(folder: string): void {
  try {
    fs.writeFileSync(path.join(folder, ".gitignore"), "activity-timeline.jsonl\n", { flag: "wx" });
  } catch {
    // Already there.
  }
}

function blankProject(): ProjectActivity {
  return { stages: blankStages(), thinkingBlocks: [], createdFiles: [] };
}

const PLANNING_STEPS: readonly string[] = ["spec_expansion", "research", "architecture", "planning"];

export class LiveActivityBuffer {
  private readonly projects = new Map<string, ProjectActivity>();
  private readonly timelinePaths = new Map<string, string>();
  private readonly now: () => number;

  constructor(options: { readonly now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  /** Links a project's workspace so planning/architecture milestones persist and replay across restarts. */
  attachProjectWorkspace(projectId: string, workspaceDir: string): void {
    if (!projectId || !workspaceDir) return;
    const timelinePath = path.join(workspaceDir, ".ef-harness", "activity-timeline.jsonl");
    if (this.timelinePaths.get(projectId) === timelinePath) return;
    this.timelinePaths.set(projectId, timelinePath);
    try {
      if (!fs.existsSync(timelinePath)) return;
      const lines = fs.readFileSync(timelinePath, "utf8").split(/\r?\n/).filter((line) => line.trim().length > 0);
      for (const line of lines.slice(-300)) {
        try {
          const parsed = JSON.parse(line) as LiveActivityEvent;
          if (parsed && typeof parsed.type === "string" && parsed.payload && typeof parsed.payload === "object") {
            this.applyEvent(parsed, true);
          }
        } catch {
          // Skip malformed line.
        }
      }
    } catch {
      // Ignore unreadable timeline file.
    }
  }

  applyEvent(event: LiveActivityEvent, fromDisk = false): void {
    const projectId = event.payload.projectId;
    // A check verdict belongs to the activity history, not to the thinking blocks a reconnect replays.
    if (projectId.length === 0 || event.type === "model.answer.checked") return;
    const project = this.project(projectId);
    if (event.type === "model.thinking.started") this.applyStarted(project, event.payload);
    else if (event.type === "model.thinking.delta") this.applyDelta(project, event.payload);
    else if (event.type === "model.thinking.completed") this.applyCompleted(project, event.payload);
    else this.applyFile(project, event.payload);
    if (!fromDisk && event.type !== "model.thinking.delta") {
      const timelinePath = this.timelinePaths.get(projectId);
      if (timelinePath) {
        try {
          // A project folder that was deleted or moved must not come back holding only this file.
          if (!fs.existsSync(path.dirname(path.dirname(timelinePath)))) return;
          fs.mkdirSync(path.dirname(timelinePath), { recursive: true });
          ignoreTimeline(path.dirname(timelinePath));
          fs.appendFileSync(timelinePath, `${JSON.stringify(event)}\n`, "utf8");
        } catch {
          // Non-fatal disk write failure.
        }
      }
    }
  }

  applyPipelineStage(payload: Record<string, unknown>): void {
    const projectId = typeof payload.projectId === "string" ? payload.projectId : "";
    const stageName = typeof payload.stage === "string" ? payload.stage : "";
    const rawStatus = typeof payload.status === "string" ? payload.status : "";
    if (projectId.length === 0 || !isLivePipelineStage(stageName)) return;
    const project = this.project(projectId);
    const stage = project.stages.find((item) => item.stage === stageName);
    if (!stage) return;
    const elapsed = typeof payload.elapsedMs === "number" && Number.isFinite(payload.elapsedMs) ? Math.max(0, payload.elapsedMs) : null;
    if (rawStatus === "started") {
      // Planning went back to this step, so a later step still marked running belongs to the abandoned try.
      const at = PLANNING_STEPS.indexOf(stageName);
      for (const later of project.stages) {
        if (at < 0 || PLANNING_STEPS.indexOf(later.stage) <= at || later.status !== "running") continue;
        later.status = "failed";
        later.completedAt = this.now();
        later.elapsedMs = later.startedAt !== null ? Math.max(0, later.completedAt - later.startedAt) : 0;
      }
    }
    if (rawStatus === "started" || rawStatus === "running") {
      // A new try begins only on "started": a late "running" heartbeat must not revive a finished stage.
      const again = rawStatus === "started" && (stage.status === "completed" || stage.status === "failed");
      if (again) {
        const ended = { status: stage.status, startedAt: stage.startedAt, completedAt: stage.completedAt, elapsedMs: stage.elapsedMs };
        stage.earlier = [...(stage.earlier ?? []), ended].slice(-5);
        stage.attempt = (stage.attempt ?? 1) + 1;
      }
      if (again || stage.status === "pending" || stage.startedAt === null) {
        stage.status = "running";
        stage.startedAt = this.now();
        stage.completedAt = null;
        stage.elapsedMs = elapsed;
      }
      return;
    }
    if (rawStatus === "complete" || rawStatus === "completed") {
      const completedAt = this.now();
      stage.status = "completed";
      stage.completedAt = completedAt;
      stage.elapsedMs = elapsed ?? (stage.startedAt !== null ? Math.max(0, completedAt - stage.startedAt) : 0);
      if (stage.startedAt === null) stage.startedAt = completedAt - (stage.elapsedMs ?? 0);
      return;
    }
    if (rawStatus === "stopped") {
      // Paused or stopped by the person: not running, not finished, and the next start is a fresh one.
      stage.status = "pending";
      stage.startedAt = null;
      stage.completedAt = null;
      stage.elapsedMs = elapsed;
      return;
    }
    if (rawStatus === "failed" || rawStatus === "error") {
      const completedAt = this.now();
      stage.status = "failed";
      stage.completedAt = completedAt;
      stage.elapsedMs = elapsed ?? (stage.startedAt !== null ? Math.max(0, completedAt - stage.startedAt) : 0);
      if (stage.startedAt === null) stage.startedAt = completedAt;
    }
  }

  snapshot(projectId: string): LiveActivitySnapshot {
    const project = this.projects.get(projectId) ?? blankProject();
    const stages = project.stages.map((stage) => ({ ...stage }));
    const now = this.now();
    const totalElapsedMs = stages.reduce((sum, stage) => {
      if (stage.elapsedMs !== null && stage.status !== "running") return sum + stage.elapsedMs;
      if (stage.status === "running" && stage.startedAt !== null) return sum + Math.max(0, now - stage.startedAt);
      return sum + (stage.elapsedMs ?? 0);
    }, 0);
    const activelyThinking = project.thinkingBlocks.some((block) => block.status === "thinking");
    const autonomousRunning = stages.some((stage) => stage.status === "running" && stage.stage !== "discovery");
    const isRunning = activelyThinking || autonomousRunning;
    return {
      projectId,
      stages,
      thinkingBlocks: snapshotThinkingBlocks(project.thinkingBlocks),
      createdFiles: project.createdFiles.map((file) => ({ ...file })),
      totalElapsedMs,
      isRunning,
    };
  }

  reset(projectId: string): void {
    this.projects.delete(projectId);
  }

  failRunning(projectId: string): void {
    if (projectId.length === 0) return;
    const project = this.project(projectId);
    const completedAt = this.now();
    for (const stage of project.stages) {
      if (stage.status !== "running") continue;
      stage.status = "failed";
      stage.completedAt = completedAt;
      stage.elapsedMs = stage.elapsedMs ?? (stage.startedAt !== null ? Math.max(0, completedAt - stage.startedAt) : 0);
    }
    for (const block of project.thinkingBlocks) {
      if (block.status === "thinking") block.status = "failed";
    }
  }

  private project(projectId: string): ProjectActivity {
    const existing = this.projects.get(projectId);
    if (existing) return existing;
    const created = blankProject();
    this.projects.set(projectId, created);
    return created;
  }

  private applyStarted(project: ProjectActivity, payload: LiveThinkingStarted): void {
    const stage = isLivePipelineStage(payload.stage)
      ? project.stages.find((item) => item.stage === payload.stage)
      : undefined;
    if (stage && stage.status === "pending") {
      stage.status = "running";
      stage.startedAt = payload.startedAt;
    }
    if (project.thinkingBlocks.some((block) => block.callId === payload.callId)) return;
    project.thinkingBlocks.push({
      callId: payload.callId,
      projectId: payload.projectId,
      stage: payload.stage,
      role: payload.role,
      feature: payload.feature,
      label: payload.label,
      model: payload.model,
      reasoningEffort: payload.reasoningEffort,
      status: "thinking",
      startedAt: payload.startedAt,
      elapsedMs: 0,
      reasoningText: "",
      reasoningTokens: 0,
      outputTokens: 0,
    });
    if (project.thinkingBlocks.length > THINKING_BLOCK_CAP) {
      project.thinkingBlocks.splice(0, project.thinkingBlocks.length - THINKING_BLOCK_CAP);
    }
  }

  private applyDelta(project: ProjectActivity, payload: LiveThinkingDelta): void {
    const block = project.thinkingBlocks.find((item) => item.callId === payload.callId);
    if (!block || block.status !== "thinking") return;
    if (payload.textDelta.length > 0) {
      const combined = block.reasoningText + payload.textDelta;
      if (combined.length > THINKING_TEXT_CAP) {
        const marker = "… [earlier thinking trimmed] …\n";
        block.reasoningText = marker + combined.slice(-(THINKING_TEXT_CAP - marker.length));
      } else {
        block.reasoningText = combined;
      }
    }
    if (typeof payload.outputChars === "number" && Number.isFinite(payload.outputChars)) {
      block.outputChars = Math.max(0, payload.outputChars);
    }
    block.elapsedMs = Math.max(0, payload.elapsedMs);
    const stage = isLivePipelineStage(payload.stage)
      ? project.stages.find((item) => item.stage === payload.stage)
      : undefined;
    if (stage && stage.status === "running") stage.elapsedMs = block.elapsedMs;
  }

  private applyCompleted(project: ProjectActivity, payload: LiveThinkingCompleted): void {
    const block = project.thinkingBlocks.find((item) => item.callId === payload.callId);
    if (!block) return;
    block.status = payload.status === "failed" ? "failed" : "completed";
    block.elapsedMs = Math.max(0, payload.elapsedMs);
    block.reasoningTokens = Math.max(0, payload.reasoningTokens);
    block.outputTokens = Math.max(0, payload.outputTokens);
    block.model = payload.model;
    block.reasoningEffort = payload.reasoningEffort;
    if (payload.errorMessage && payload.errorMessage.length > 0) block.errorMessage = payload.errorMessage;
    else delete block.errorMessage;
  }

  private applyFile(project: ProjectActivity, payload: LiveFileCreated): void {
    const existing = project.createdFiles.find((file) => file.filePath === payload.filePath);
    if (existing) {
      const index = project.createdFiles.indexOf(existing);
      project.createdFiles[index] = { ...payload };
      return;
    }
    project.createdFiles.push({ ...payload });
    if (project.createdFiles.length > CREATED_FILE_CAP) {
      project.createdFiles.splice(0, project.createdFiles.length - CREATED_FILE_CAP);
    }
  }
}
