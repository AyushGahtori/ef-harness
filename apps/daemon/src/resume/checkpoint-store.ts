import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ArchitectureViolation, FeaturePlanDocument, MasterPlan, Phase0Recipe, SealReceipt } from "@ef-harness/planner";
import type { ArchitectureStageAccepted } from "../pipeline/architecture-stage.js";
import type { ExpandedSpecArtifact } from "../pipeline/spec-expansion-stage.js";
import { redactChatText } from "../chat/send-chat.js";

export const RESUME_STAGES = [
  "discovery",
  "spec_expansion",
  "research",
  "architecture",
  "planning",
  "plan_preview",
  "coding",
] as const;

export type ResumeStage = (typeof RESUME_STAGES)[number];

export type MasterPlanDocument = MasterPlan;
export type WaveArchitectureResult = unknown;

export interface DevCompletedFeature {
  readonly completedAt: number;
  readonly featurePlan: FeaturePlanDocument;
  readonly sealReceipt: SealReceipt;
  readonly workerBriefs: ReadonlyArray<readonly [string, unknown]>;
  readonly hiddenChecks?: readonly unknown[];
  /** What the feature was planned from, and the group ids it was planned under (see pipeline/feature-reuse.ts). */
  readonly inputsHash?: string;
  readonly groupIds?: readonly string[];
  /** Kept across a changed answer or plan change: reused only when what it was planned from is the same. */
  readonly carried?: boolean;
}

export interface DevPlanningCheckpoint {
  readonly completedAt?: number;
  readonly masterPlan?: MasterPlanDocument;
  readonly phase0Recipes?: readonly Phase0Recipe[];
  readonly wave1ArchResult?: WaveArchitectureResult | null;
  readonly completedFeatures?: Readonly<Record<string, DevCompletedFeature>>;
  /** Feature ids whose bodies live in `dev-checkpoints/<workItem>/planning/<featureId>.json`. */
  readonly completedFeatureIds?: readonly string[];
  readonly partialFeaturePlans?: Readonly<Record<string, unknown>>;
}

export interface DevPipelineCheckpoint {
  readonly schema: "dev-checkpoint@1";
  readonly projectId: string;
  readonly workItemId: string;
  readonly decisionsHash: string;
  /** A hash per answer the work was built from, so a change can be traced to what it makes stale. */
  readonly answers?: import("./answer-change.js").AnswerMarks;
  readonly updatedAt: number;
  readonly lastFailedStage: ResumeStage | null;
  readonly lastError: string | null;
  readonly stages: {
    readonly spec_expansion?: {
      readonly completedAt: number;
      readonly expandedSpec: ExpandedSpecArtifact;
    };
    readonly research?: {
      readonly completedAt: number;
      readonly citations: readonly { readonly id: string; readonly title: string; readonly text: string }[];
    };
    readonly architecture?: {
      readonly completedAt?: number;
      readonly accepted?: ArchitectureStageAccepted;
      readonly lastDraftRaw?: string;
      readonly lastViolations?: readonly ArchitectureViolation[];
    };
    readonly planning?: DevPlanningCheckpoint;
  };
}

export interface DevResumeSummary {
  readonly enabled: boolean;
  readonly canResume: boolean;
  readonly interrupted: boolean;
  readonly nextStage: ResumeStage;
  readonly label: string;
  readonly completedStages: readonly ResumeStage[];
  readonly cachedFeatureCount: number;
  readonly totalFeatureCount: number;
  readonly completedTaskCount: number;
  readonly totalTaskCount: number;
  readonly hasArchitectureDraftRepair: boolean;
  readonly checkpointCorrupt: boolean;
  readonly lastError: string | null;
  readonly updatedAt: number | null;
}

export interface CheckpointLoad {
  readonly ok: true;
  readonly checkpoint: DevPipelineCheckpoint;
}

export interface CheckpointLoadFailure {
  readonly ok: false;
  readonly reason: "missing" | "corrupt" | "schema_mismatch";
  readonly message?: string;
}

const STAGE_RANK: Readonly<Record<ResumeStage, number>> = {
  discovery: 0,
  spec_expansion: 1,
  research: 2,
  architecture: 3,
  planning: 4,
  plan_preview: 5,
  coding: 6,
};

const ACTIVE_PHASES = new Set(["spec_expansion", "research", "architecture", "planning", "building", "plan_preview"]);

export function checkpointFile(projectDataDir: string, workItemId: string): string {
  return path.join(projectDataDir, "dev-checkpoints", `${safeToken(workItemId)}.json`);
}

/**
 * Identity of the settled decisions a checkpoint was built from: each decision's id, value and status, sorted.
 * Raw chat turns are deliberately not hashed: a message that settles no decision (for example "hello") must not
 * discard completed planning. Existing checkpoints written by the older formula are invalidated once by this change.
 */
export function computeDecisionsHash(stateDb: { writer: { all: (sql: string) => readonly unknown[] } }): string {
  const settled: Array<{ id: string; value: string; status: string }> = [];
  let rows: readonly Record<string, unknown>[] = [];
  try {
    rows = stateDb.writer.all("SELECT id, text, fields FROM nodes") as readonly Record<string, unknown>[];
  } catch {
    rows = [];
  }
  for (const row of rows) {
    const id = typeof row.id === "string" ? row.id : "";
    const text = typeof row.text === "string" ? row.text : "";
    const fields = parseRecord(row.fields);
    if (!fields || fields.status !== "settled" || id.length === 0) continue;
    settled.push({ id, value: redactChatText(text), status: "settled" });
  }
  settled.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return createHash("sha256").update(canonicalJson({ settled })).digest("hex");
}

export function loadCheckpoint(projectDataDir: string, workItemId: string): CheckpointLoad | CheckpointLoadFailure {
  const live = liveCheckpoints.get(liveKey(projectDataDir, workItemId));
  if (live) return { ok: true, checkpoint: live.checkpoint };
  return loadCheckpointFromDisk(projectDataDir, workItemId);
}

function loadCheckpointFromDisk(projectDataDir: string, workItemId: string): CheckpointLoad | CheckpointLoadFailure {
  const file = checkpointFile(projectDataDir, workItemId);
  const primary = readCheckpointFile(file);
  if (primary.ok) return { ok: true, checkpoint: attachFeatureFiles(projectDataDir, primary.checkpoint) };
  if (primary.reason === "missing" || primary.reason === "corrupt") {
    const backup = readCheckpointFile(`${file}.bak`);
    if (backup.ok) return { ok: true, checkpoint: attachFeatureFiles(projectDataDir, backup.checkpoint) };
  }
  return primary;
}

function readCheckpointFile(file: string): CheckpointLoad | CheckpointLoadFailure {
  if (!fs.existsSync(file)) return { ok: false, reason: "missing" };
  let parsed: unknown;
  try {
    parsed = decodeBigInts(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (error) {
    return { ok: false, reason: "corrupt", message: error instanceof Error ? error.message : "unreadable checkpoint" };
  }
  if (!isCheckpoint(parsed)) {
    const schema = parsed && typeof parsed === "object" && "schema" in parsed ? String((parsed as { schema: unknown }).schema) : "unknown";
    return { ok: false, reason: "schema_mismatch", message: `checkpoint schema ${schema}` };
  }
  return { ok: true, checkpoint: parsed };
}

export function saveAtomic(projectDataDir: string, checkpoint: DevPipelineCheckpoint): void {
  const key = liveKey(projectDataDir, checkpoint.workItemId);
  const existing = liveCheckpoints.get(key);
  if (existing?.timer) {
    clearTimeout(existing.timer);
    existing.timer = null;
  }
  const features = checkpoint.stages.planning?.completedFeatures ?? {};
  for (const [featureId, feature] of Object.entries(features)) {
    writeJsonAtomic(featureFile(projectDataDir, checkpoint.workItemId, featureId), { featureId, feature });
  }
  writeIndex(projectDataDir, checkpoint);
  liveCheckpoints.set(key, {
    dir: projectDataDir,
    workItemId: checkpoint.workItemId,
    checkpoint,
    dirtyFeatures: new Set(),
    deletedFeatures: new Set(),
    timer: null,
  });
}

function renameReplacing(from: string, to: string): void {
  let last: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") throw error;
      last = error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  throw last instanceof Error ? last : new Error("checkpoint rename failed");
}

export function patchStage(
  projectDataDir: string,
  base: Pick<DevPipelineCheckpoint, "projectId" | "workItemId" | "decisionsHash" | "answers">,
  patch: {
    readonly stage: "spec_expansion" | "research" | "architecture" | "planning";
    readonly value?: DevPipelineCheckpoint["stages"]["spec_expansion"] | DevPipelineCheckpoint["stages"]["research"] | DevPipelineCheckpoint["stages"]["architecture"] | DevPipelineCheckpoint["stages"]["planning"];
    readonly featureId?: string;
    readonly feature?: DevCompletedFeature;
    /** With featureId: drops that feature's saved plan, so a later run plans it again. */
    readonly removeFeature?: boolean;
    readonly lastFailedStage?: ResumeStage | null;
    readonly lastError?: string | null;
    readonly now?: number;
  },
): DevPipelineCheckpoint {
  const key = liveKey(projectDataDir, base.workItemId);
  let live = liveCheckpoints.get(key);
  if (!live) {
    const loaded = loadCheckpointFromDisk(projectDataDir, base.workItemId);
    const current: DevPipelineCheckpoint = loaded.ok
      ? loaded.checkpoint
      : {
          schema: "dev-checkpoint@1",
          projectId: base.projectId,
          workItemId: base.workItemId,
          decisionsHash: base.decisionsHash,
          ...(base.answers ? { answers: base.answers } : {}),
          updatedAt: patch.now ?? Date.now(),
          lastFailedStage: null,
          lastError: null,
          stages: {},
        };
    live = {
      dir: projectDataDir,
      workItemId: base.workItemId,
      checkpoint: current,
      dirtyFeatures: new Set(),
      deletedFeatures: new Set(),
      timer: null,
    };
    liveCheckpoints.set(key, live);
  }
  const current = live.checkpoint;
  const stages = { ...current.stages };
  if (patch.stage === "planning" && patch.featureId && patch.removeFeature === true) {
    const planning = { ...(stages.planning ?? {}) };
    const completed = { ...(planning.completedFeatures ?? {}) };
    delete completed[patch.featureId];
    planning.completedFeatures = completed;
    stages.planning = planning;
  } else if (patch.stage === "planning" && patch.featureId && patch.feature) {
    const planning = { ...(stages.planning ?? {}) };
    planning.completedFeatures = { ...(planning.completedFeatures ?? {}), [patch.featureId]: patch.feature };
    stages.planning = planning;
  } else if (patch.value) {
    stages[patch.stage] = patch.value as never;
  }
  const next: DevPipelineCheckpoint = {
    ...current,
    decisionsHash: base.decisionsHash,
    ...(base.answers ? { answers: base.answers } : {}),
    updatedAt: patch.now ?? Date.now(),
    lastFailedStage: patch.lastFailedStage === undefined ? current.lastFailedStage : patch.lastFailedStage,
    lastError: patch.lastError === undefined ? current.lastError : redactChatText(patch.lastError ?? ""),
    stages,
  };
  live.checkpoint = next;
  const featureNote = patch.stage === "planning" && typeof patch.featureId === "string" && (patch.feature !== undefined || patch.removeFeature === true);
  if (featureNote && patch.featureId) {
    if (patch.removeFeature === true) {
      live.deletedFeatures.add(patch.featureId);
      live.dirtyFeatures.delete(patch.featureId);
    } else {
      live.dirtyFeatures.add(patch.featureId);
      live.deletedFeatures.delete(patch.featureId);
    }
    scheduleFeatureWrite(live);
    return next;
  }
  if (live.timer) {
    clearTimeout(live.timer);
    live.timer = null;
  }
  // A planning value is the stage-end snapshot: flush every feature body, not only the ones already waiting.
  if (patch.stage === "planning" && patch.value) {
    for (const featureId of Object.keys(next.stages.planning?.completedFeatures ?? {})) live.dirtyFeatures.add(featureId);
  }
  writeDirtyFeatures(live);
  return next;
}

/** The tail of each queued write, per key. A key is removed once its tail is the last one settled. */
const checkpointWriteTails = new Map<string, Promise<void>>();

/**
 * Runs `write` after every earlier write queued under the same key has settled. A write that throws rejects only its own
 * caller: the queue moves on, so one failed save cannot block the saves queued after it. Writes for different keys do not wait
 * on each other. Callers must not await another write on the same key from inside `write`.
 */
export function serialiseCheckpointWrite<T>(key: string, write: () => T | Promise<T>): Promise<T> {
  const previous = checkpointWriteTails.get(key) ?? Promise.resolve();
  const run = previous.then(() => write());
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  checkpointWriteTails.set(key, tail);
  void tail.then(() => {
    if (checkpointWriteTails.get(key) === tail) checkpointWriteTails.delete(key);
  });
  return run;
}

/** patchStage through the per-work-item queue, for async callers. Concurrent patches of one work item all land, in order. */
export function patchStageQueued(
  projectDataDir: string,
  base: Pick<DevPipelineCheckpoint, "projectId" | "workItemId" | "decisionsHash">,
  patch: Parameters<typeof patchStage>[2],
): Promise<DevPipelineCheckpoint> {
  return serialiseCheckpointWrite(checkpointFile(projectDataDir, base.workItemId), () =>
    patchStage(projectDataDir, base, patch),
  );
}

/**
 * P1: the answers changed. The work made for the old answers is moved aside, not deleted, and work made earlier for the
 * new answers comes back. Returns the returned checkpoint, or null when these answers are new.
 */
export function swapCheckpointForAnswers(projectDataDir: string, workItemId: string, old: DevPipelineCheckpoint, hash: string): DevPipelineCheckpoint | null {
  const file = checkpointFile(projectDataDir, workItemId);
  const kept = (of: string): string => path.join(path.dirname(file), "previous", `${path.basename(file, ".json")}-${of.slice(0, 16)}.json`);
  flushCheckpointWrites();
  if (fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(kept(old.decisionsHash)), { recursive: true });
    fs.copyFileSync(file, kept(old.decisionsHash));
  }
  // Each feature plan is its own file, so the folder is set aside with the index.
  const folder = featureDir(projectDataDir, workItemId);
  const keptFolder = (of: string): string => kept(of).replace(/\.json$/, "");
  if (fs.existsSync(folder)) {
    fs.rmSync(keptFolder(old.decisionsHash), { recursive: true, force: true });
    fs.cpSync(folder, keptFolder(old.decisionsHash), { recursive: true });
  }
  clearCheckpoint(projectDataDir, workItemId, "spec_expansion");
  if (!fs.existsSync(kept(hash))) return null;
  fs.copyFileSync(kept(hash), file);
  if (fs.existsSync(keptFolder(hash))) fs.cpSync(keptFolder(hash), folder, { recursive: true });
  const loaded = loadCheckpoint(projectDataDir, workItemId);
  return loaded.ok && loaded.checkpoint?.decisionsHash === hash ? loaded.checkpoint : null;
}

/**
 * M5: the design and plan are made again, and each saved feature plan stays available to the new plan. `drop` names the
 * features a change is about; `keep` says which earlier stages stay as they are.
 */
export function carryFeaturePlans(
  projectDataDir: string,
  old: DevPipelineCheckpoint,
  options: {
    readonly decisionsHash: string;
    readonly answers?: DevPipelineCheckpoint["answers"];
    readonly drop?: ReadonlySet<string>;
    readonly keep?: readonly ("spec_expansion" | "research")[];
  },
): DevPipelineCheckpoint {
  const completed: Record<string, DevCompletedFeature> = {};
  for (const [id, feature] of Object.entries(old.stages.planning?.completedFeatures ?? {})) {
    // A plan saved without its fingerprint cannot be shown to be untouched, so it is planned again.
    if (!options.drop?.has(id) && feature.inputsHash) completed[id] = { ...feature, carried: true };
  }
  clearCheckpoint(projectDataDir, old.workItemId, "spec_expansion");
  const stages: Record<string, unknown> = { planning: { completedFeatures: completed } };
  for (const stage of options.keep ?? []) if (old.stages[stage]) stages[stage] = old.stages[stage];
  const next: DevPipelineCheckpoint = {
    ...old,
    decisionsHash: options.decisionsHash,
    ...(options.answers ? { answers: options.answers } : {}),
    updatedAt: Date.now(),
    lastFailedStage: null,
    lastError: null,
    stages: stages as DevPipelineCheckpoint["stages"],
  };
  saveAtomic(projectDataDir, next);
  return next;
}

export function clearCheckpoint(projectDataDir: string, workItemId: string, fromStage?: ResumeStage): void {
  const file = checkpointFile(projectDataDir, workItemId);
  const key = liveKey(projectDataDir, workItemId);
  const live = liveCheckpoints.get(key);
  if (live?.timer) clearTimeout(live.timer);
  if (!fromStage || fromStage === "discovery" || fromStage === "spec_expansion") {
    fs.rmSync(file, { force: true });
    fs.rmSync(featureDir(projectDataDir, workItemId), { recursive: true, force: true });
    liveCheckpoints.delete(key);
    return;
  }
  const loaded = loadCheckpoint(projectDataDir, workItemId);
  if (!loaded.ok) return;
  const rank = STAGE_RANK[fromStage];
  const stages = { ...loaded.checkpoint.stages };
  if (rank <= STAGE_RANK.research) delete stages.research;
  if (rank <= STAGE_RANK.architecture) delete stages.architecture;
  if (rank <= STAGE_RANK.planning) {
    delete stages.planning;
    fs.rmSync(featureDir(projectDataDir, workItemId), { recursive: true, force: true });
  }
  saveAtomic(projectDataDir, { ...loaded.checkpoint, stages, updatedAt: Date.now() });
}

export function inspectResumeSummary(
  runtime: {
    readonly projectId: string;
    readonly workItemId: string;
    readonly stateDbPath: string;
    readonly phase: string;
    readonly stateDb: { getMeta: (key: string) => string | null; writer: { all: (sql: string) => readonly unknown[] } };
  },
  inFlightActive: boolean,
): DevResumeSummary {
  const enabled = true;
  const projectDataDir = path.dirname(runtime.stateDbPath);
  const loaded = loadCheckpoint(projectDataDir, runtime.workItemId);
  const corrupt = !loaded.ok && loaded.reason !== "missing";
  const checkpoint = loaded.ok ? loaded.checkpoint : null;
  const completed = completedStages(checkpoint);
  const cachedFeatureCount = checkpoint ? Object.keys(checkpoint.stages.planning?.completedFeatures ?? {}).length : 0;
  const counts = taskCounts(runtime.stateDb);
  const planRaw = runtime.stateDb.getMeta("pipeline_plan_snapshot");
  const plan = parseRecord(planRaw);
  const accepted = checkpoint?.stages.architecture?.accepted;
  const archFeatureCount =
    accepted?.lockedSkeleton?.featureIds?.length ??
    accepted?.nodes?.filter((node) => node.kind === "feature").length ??
    0;
  const totalFeatureCount = Math.max(
    cachedFeatureCount,
    archFeatureCount,
    Array.isArray(plan?.features) ? plan.features.length : 0,
  );
  const hasArchitectureDraftRepair = Boolean(
    checkpoint?.stages.architecture?.lastDraftRaw && (checkpoint.stages.architecture.lastViolations?.length ?? 0) >= 0
      && !checkpoint.stages.architecture.accepted,
  );
  const nextStage = nextResumeStage(runtime.phase, checkpoint, plan);
  const interrupted = enabled && !inFlightActive && ACTIVE_PHASES.has(runtime.phase);
  const canResume = enabled && !inFlightActive && (interrupted || completed.length > 0 || corrupt || nextStage !== "discovery");
  return {
    enabled,
    canResume,
    interrupted,
    nextStage,
    label: resumeLabel(nextStage, cachedFeatureCount, totalFeatureCount, counts, hasArchitectureDraftRepair),
    completedStages: completed,
    cachedFeatureCount,
    totalFeatureCount,
    completedTaskCount: counts.done,
    totalTaskCount: counts.total,
    hasArchitectureDraftRepair,
    checkpointCorrupt: corrupt,
    lastError: checkpoint?.lastError ?? (corrupt && !loaded.ok ? loaded.message ?? loaded.reason : null),
    updatedAt: checkpoint?.updatedAt ?? null,
  };
}

export function shouldReuseStage(
  stage: "spec_expansion" | "research" | "architecture" | "planning",
  fromStage: ResumeStage | undefined,
  checkpoint: DevPipelineCheckpoint | null,
): boolean {
  if (!checkpoint) return false;
  if (fromStage && STAGE_RANK[fromStage] <= STAGE_RANK[stage]) return false;
  if (stage === "spec_expansion") return Boolean(checkpoint.stages.spec_expansion);
  if (stage === "research") return Boolean(checkpoint.stages.research);
  if (stage === "architecture") return Boolean(checkpoint.stages.architecture?.accepted);
  return Boolean(checkpoint.stages.planning?.completedAt);
}

function nextResumeStage(
  phase: string,
  checkpoint: DevPipelineCheckpoint | null,
  plan: Record<string, unknown> | null,
): ResumeStage {
  if (phase === "building") return "coding";
  if (phase === "plan_preview" || plan?.status === "ready") return "plan_preview";
  if (checkpoint?.stages.architecture?.accepted && phase === "planning") return "planning";
  if (checkpoint?.stages.planning && Object.keys(checkpoint.stages.planning.completedFeatures ?? {}).length > 0 && !checkpoint.stages.planning.completedAt) {
    return "planning";
  }
  if (checkpoint?.stages.research && !checkpoint.stages.architecture?.accepted) return "architecture";
  if (checkpoint?.stages.spec_expansion && !checkpoint.stages.research) return "research";
  if (!checkpoint?.stages.spec_expansion && (phase === "spec_expansion" || phase === "discovering")) {
    return phase === "discovering" ? "discovery" : "spec_expansion";
  }
  if (phase === "architecture") return "architecture";
  if (phase === "research") return "research";
  if (phase === "planning") return "planning";
  return checkpoint?.stages.spec_expansion ? "research" : "discovery";
}

function resumeLabel(
  stage: ResumeStage,
  cached: number,
  total: number,
  tasks: { done: number; total: number },
  repair: boolean,
): string {
  if (stage === "planning" && total > 0) return `Planning (${cached}/${total} features cached)`;
  if (stage === "architecture" && repair) return "Architecture (repair draft)";
  if (stage === "coding" && tasks.total > 0) return `Coding (Task ${tasks.done + 1}/${tasks.total})`;
  if (stage === "spec_expansion") return "Spec Expansion";
  if (stage === "research") return "Research";
  if (stage === "plan_preview") return "Plan preview";
  if (stage === "discovery") return "Discovery";
  return stage;
}

function completedStages(checkpoint: DevPipelineCheckpoint | null): ResumeStage[] {
  if (!checkpoint) return [];
  const out: ResumeStage[] = [];
  if (checkpoint.stages.spec_expansion) out.push("spec_expansion");
  if (checkpoint.stages.research) out.push("research");
  if (checkpoint.stages.architecture?.accepted) out.push("architecture");
  if (checkpoint.stages.planning?.completedAt) out.push("planning");
  return out;
}

function taskCounts(stateDb: { writer: { all: (sql: string) => readonly unknown[] } }): { done: number; total: number } {
  try {
    const rows = stateDb.writer.all("SELECT state FROM task_runtime") as readonly Record<string, unknown>[];
    let done = 0;
    for (const row of rows) {
      const state = typeof row.state === "string" ? row.state : "";
      if (state === "MERGED_TO_FEATURE" || state === "ACCEPTED") done += 1;
    }
    return { done, total: rows.length };
  } catch {
    return { done: 0, total: 0 };
  }
}

function isCheckpoint(value: unknown): value is DevPipelineCheckpoint {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.schema === "dev-checkpoint@1" && typeof record.projectId === "string" && typeof record.workItemId === "string" && record.stages !== null && typeof record.stages === "object";
}

// P7: the saved draft is what the next step works from, so it is kept word for word. Only the error text, which is
// shown and logged, is filtered.
function redactCheckpoint(checkpoint: DevPipelineCheckpoint): DevPipelineCheckpoint {
  return {
    ...checkpoint,
    lastError: checkpoint.lastError ? redactChatText(checkpoint.lastError) : checkpoint.lastError,
    stages: { ...checkpoint.stages },
  };
}

function parseRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string" && value.length > 0) {
    try {
      return parseRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sortValue(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortValue((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function encodeBigInts(value: unknown): unknown {
  if (typeof value === "bigint") return { $u: value.toString() };
  if (Array.isArray(value)) return value.map((item) => encodeBigInts(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = encodeBigInts(item);
    return out;
  }
  return value;
}

export function decodeBigInts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => decodeBigInts(item));
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.$u === "string" && Object.keys(record).length === 1) {
      try {
        return BigInt(record.$u);
      } catch {
        return value;
      }
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) out[key] = decodeBigInts(item);
    return out;
  }
  return value;
}

/** Feature notes wait at least this long before they touch disk. Stage end and shutdown flush sooner. */
export const CHECKPOINT_WRITE_DEBOUNCE_MS = 1_000;

interface LiveCheckpoint {
  readonly dir: string;
  readonly workItemId: string;
  checkpoint: DevPipelineCheckpoint;
  dirtyFeatures: Set<string>;
  deletedFeatures: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
}

const liveCheckpoints = new Map<string, LiveCheckpoint>();
let checkpointExitHooked = false;

function liveKey(projectDataDir: string, workItemId: string): string {
  return `${path.resolve(projectDataDir)}\0${workItemId}`;
}

function featureDir(projectDataDir: string, workItemId: string): string {
  return path.join(projectDataDir, "dev-checkpoints", safeToken(workItemId), "planning");
}

function featureFile(projectDataDir: string, workItemId: string, featureId: string): string {
  return path.join(featureDir(projectDataDir, workItemId), `${safeToken(featureId)}.json`);
}

function ensureCheckpointExitHook(): void {
  if (checkpointExitHooked) return;
  checkpointExitHooked = true;
  // "exit" runs on process.exit() too; "beforeExit" does not. The flush is synchronous, which an exit handler requires.
  process.on("exit", () => {
    flushCheckpointWrites();
  });
}

/** Writes every debounced feature note now. The timer is cleared first, so shutdown is not waiting on it. */
export function flushCheckpointWrites(): void {
  for (const live of liveCheckpoints.values()) {
    if (live.timer) {
      clearTimeout(live.timer);
      live.timer = null;
    }
    if (live.dirtyFeatures.size === 0 && live.deletedFeatures.size === 0) continue;
    writeDirtyFeatures(live);
  }
}

function scheduleFeatureWrite(live: LiveCheckpoint): void {
  ensureCheckpointExitHook();
  if (live.timer) return;
  const timer = setTimeout(() => {
    live.timer = null;
    if (live.dirtyFeatures.size === 0 && live.deletedFeatures.size === 0) return;
    try {
      writeDirtyFeatures(live);
    } catch {
      // A locked or full disk must not take the daemon down from a timer. The notes stay in memory and the next note or the stage-end flush writes them.
      for (const featureId of Object.keys(live.checkpoint.stages.planning?.completedFeatures ?? {})) live.dirtyFeatures.add(featureId);
    }
  }, CHECKPOINT_WRITE_DEBOUNCE_MS);
  if (typeof timer.unref === "function") timer.unref();
  live.timer = timer;
}

function writeDirtyFeatures(live: LiveCheckpoint): void {
  if (!fs.existsSync(live.dir)) {
    liveCheckpoints.delete(liveKey(live.dir, live.workItemId));
    return;
  }
  const dirty = [...live.dirtyFeatures];
  const deleted = [...live.deletedFeatures];
  live.dirtyFeatures.clear();
  live.deletedFeatures.clear();
  const planning = live.checkpoint.stages.planning;
  for (const featureId of deleted) {
    fs.rmSync(featureFile(live.dir, live.workItemId, featureId), { force: true });
  }
  for (const featureId of dirty) {
    const feature = planning?.completedFeatures?.[featureId];
    const file = featureFile(live.dir, live.workItemId, featureId);
    if (!feature) {
      fs.rmSync(file, { force: true });
      continue;
    }
    writeJsonAtomic(file, { featureId, feature });
  }
  writeIndex(live.dir, live.checkpoint);
}

function writeIndex(projectDataDir: string, checkpoint: DevPipelineCheckpoint): void {
  const file = checkpointFile(projectDataDir, checkpoint.workItemId);
  if (fs.existsSync(file)) {
    try {
      fs.copyFileSync(file, `${file}.bak`);
    } catch {
      // The previous file remains the recovery copy when the backup copy is locked.
    }
  }
  writeJsonAtomic(file, redactCheckpoint(indexCheckpoint(checkpoint)));
}

function indexCheckpoint(checkpoint: DevPipelineCheckpoint): DevPipelineCheckpoint {
  const planning = checkpoint.stages.planning;
  if (!planning) return checkpoint;
  const completedFeatureIds = Object.keys(planning.completedFeatures ?? {});
  const rest: DevPlanningCheckpoint = { ...planning };
  delete (rest as { completedFeatures?: unknown }).completedFeatures;
  return {
    ...checkpoint,
    stages: { ...checkpoint.stages, planning: { ...rest, completedFeatureIds } },
  };
}

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${randomUUID()}`;
  fs.writeFileSync(tmp, JSON.stringify(encodeBigInts(value), null, 2), "utf8");
  renameReplacing(tmp, file);
}

/** Feature files overlay an old single-file checkpoint. A directory that is not there leaves the file unchanged. */
function attachFeatureFiles(projectDataDir: string, checkpoint: DevPipelineCheckpoint): DevPipelineCheckpoint {
  const folder = featureDir(projectDataDir, checkpoint.workItemId);
  if (!fs.existsSync(folder)) return checkpoint;
  const planning: DevPlanningCheckpoint = { ...(checkpoint.stages.planning ?? {}) };
  const completed: Record<string, DevCompletedFeature> = { ...(planning.completedFeatures ?? {}) };
  for (const name of fs.readdirSync(folder)) {
    if (!name.endsWith(".json")) continue;
    try {
      const parsed = decodeBigInts(JSON.parse(fs.readFileSync(path.join(folder, name), "utf8"))) as {
        featureId?: unknown;
        feature?: unknown;
      };
      if (typeof parsed.featureId !== "string" || !parsed.feature || typeof parsed.feature !== "object") continue;
      completed[parsed.featureId] = parsed.feature as DevCompletedFeature;
    } catch {
      // One damaged feature file does not hide the rest of the checkpoint.
    }
  }
  return { ...checkpoint, stages: { ...checkpoint.stages, planning: { ...planning, completedFeatures: completed } } };
}

function safeToken(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 80) || "work-item";
}

/** Where the planning steps saved for a resume are kept, under a project's data folder. */
export const checkpointFolder = (projectDataDir: string): string => path.join(projectDataDir, "dev-checkpoints");

/** Forgets what is held in memory of a project's saved steps, before the files are put back to an earlier state. */
export function dropHeldCheckpoints(projectDataDir: string): void {
  for (const [key, live] of liveCheckpoints) {
    if (path.resolve(live.dir) !== path.resolve(projectDataDir)) continue;
    if (live.timer) clearTimeout(live.timer);
    liveCheckpoints.delete(key);
  }
}
