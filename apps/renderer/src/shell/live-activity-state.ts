import type { LiveActivityViewModel, LiveCreatedFileView, LiveStageView, LiveThinkingBlockView } from "./types.js";

export const LIVE_STAGE_ORDER = [
  "discovery",
  "spec_expansion",
  "research",
  "architecture",
  "planning",
  "coding",
] as const;

export const THINKING_TEXT_CAP = 262_144;
export const THINKING_BLOCK_CAP = 50;
export const CREATED_FILE_CAP = 200;

const STAGE_LABELS: Readonly<Record<string, string>> = {
  discovery: "Discovery",
  spec_expansion: "Spec Expansion",
  research: "Research",
  architecture: "Architecture",
  planning: "All-Waves Planning",
  coding: "Coding",
  audit: "Audit",
  chat: "Chat",
};

export function liveStageLabel(stage: string): string {
  return STAGE_LABELS[stage] ?? stage.replaceAll("_", " ");
}

export function emptyLiveActivity(): LiveActivityViewModel {
  return {
    stages: LIVE_STAGE_ORDER.map((stage) => ({
      stage,
      status: "pending",
      startedAt: null,
      completedAt: null,
      elapsedMs: null,
    })),
    thinkingBlocks: [],
    createdFiles: [],
    totalElapsedMs: 0,
    isRunning: false,
    timelineExpanded: true,
    collapsedStages: {},
    activityNowMs: 0,
    copiedFilePath: null,
  };
}

export function parseLiveActivity(raw: unknown, previous?: LiveActivityViewModel): LiveActivityViewModel {
  const base = emptyLiveActivity();
  if (!isRecord(raw)) return preserveUi(base, previous);
  const stages = parseStages(raw.stages);
  const blocks = parseBlocks(raw.thinkingBlocks, previous);
  const files = parseFiles(raw.createdFiles);
  const next = recompute({
    ...base,
    stages,
    thinkingBlocks: blocks,
    createdFiles: files,
    timelineExpanded: previous?.timelineExpanded ?? true,
    collapsedStages: previous?.collapsedStages ?? {},
    activityNowMs: previous?.activityNowMs ?? 0,
    copiedFilePath: previous?.copiedFilePath ?? null,
  });
  return next;
}

export function reduceLiveActivity(
  current: LiveActivityViewModel,
  type: string,
  payload: unknown,
): LiveActivityViewModel {
  const record = isRecord(payload) ? payload : {};
  if (type === "pipeline.stage") return applyStage(current, record);
  if (type === "pipeline.failed" || type === "pipeline.reopen_discovery") return failLiveActivity(current);
  if (type === "model.thinking.started") return applyStarted(current, record);
  if (type === "model.thinking.delta") return applyDelta(current, record);
  if (type === "model.thinking.completed") return applyCompleted(current, record);
  if (type === "artifact.file_created") return applyFile(current, record);
  return current;
}

export function cloneLiveActivity(activity: LiveActivityViewModel | null | undefined): LiveActivityViewModel {
  const source = activity ?? emptyLiveActivity();
  return {
    stages: source.stages.map((stage) => ({ ...stage })),
    thinkingBlocks: source.thinkingBlocks.map((block) => ({ ...block })),
    createdFiles: source.createdFiles.map((file) => ({ ...file })),
    totalElapsedMs: source.totalElapsedMs,
    isRunning: source.isRunning,
    timelineExpanded: source.timelineExpanded,
    collapsedStages: { ...source.collapsedStages },
    activityNowMs: source.activityNowMs,
    copiedFilePath: source.copiedFilePath,
  };
}

function preserveUi(next: LiveActivityViewModel, previous?: LiveActivityViewModel): LiveActivityViewModel {
  if (!previous) return next;
  return {
    ...next,
    timelineExpanded: previous.timelineExpanded,
    collapsedStages: { ...previous.collapsedStages },
    activityNowMs: previous.activityNowMs,
    copiedFilePath: previous.copiedFilePath,
  };
}

const PLANNING_STEPS: readonly string[] = ["spec_expansion", "research", "architecture", "planning"];

function applyStage(current: LiveActivityViewModel, payload: Record<string, unknown>): LiveActivityViewModel {
  const stageName = typeof payload.stage === "string" ? payload.stage : "";
  const rawStatus = typeof payload.status === "string" ? payload.status : "";
  if (!LIVE_STAGE_ORDER.includes(stageName as (typeof LIVE_STAGE_ORDER)[number])) return current;
  const elapsed = numberOrNull(payload.elapsedMs);
  // Planning went back to this step, so a later step still marked running belongs to the abandoned try.
  const restarted = rawStatus === "started" ? PLANNING_STEPS.indexOf(stageName) : -1;
  const stages = current.stages.map((stage) => {
    if (restarted >= 0 && PLANNING_STEPS.indexOf(stage.stage) > restarted && stage.status === "running") {
      return {
        ...stage,
        status: "failed" as const,
        completedAt: Date.now(),
        elapsedMs: stage.startedAt !== null ? Math.max(0, Date.now() - stage.startedAt) : 0,
      };
    }
    if (stage.stage !== stageName) return stage;
    if (rawStatus === "started" || rawStatus === "running") {
      if (stage.status === "running" && stage.startedAt !== null) return stage;
      const finished = stage.status === "completed" || stage.status === "failed";
      // A new try begins only on "started": a late "running" heartbeat must not revive a finished stage.
      if (finished && rawStatus !== "started") return stage;
      const ended = { status: stage.status, startedAt: stage.startedAt, completedAt: stage.completedAt, elapsedMs: stage.elapsedMs };
      return {
        ...stage,
        ...(finished ? { attempt: (stage.attempt ?? 1) + 1, earlier: [...(stage.earlier ?? []), ended].slice(-5) } : {}),
        status: "running" as const,
        startedAt: finished ? Date.now() : stage.startedAt ?? Date.now(),
        completedAt: null,
        elapsedMs: elapsed,
      };
    }
    if (rawStatus === "complete" || rawStatus === "completed") {
      return {
        ...stage,
        status: "completed" as const,
        startedAt: stage.startedAt,
        completedAt: Date.now(),
        elapsedMs: elapsed ?? stage.elapsedMs ?? 0,
      };
    }
    if (rawStatus === "stopped") {
      return { ...stage, status: "pending" as const, startedAt: null, completedAt: null, elapsedMs: elapsed };
    }
    if (rawStatus === "failed" || rawStatus === "error") {
      return {
        ...stage,
        status: "failed" as const,
        startedAt: stage.startedAt,
        completedAt: Date.now(),
        elapsedMs: elapsed ?? stage.elapsedMs ?? 0,
      };
    }
    return stage;
  });
  return recompute({ ...current, stages });
}

function applyStarted(current: LiveActivityViewModel, payload: Record<string, unknown>): LiveActivityViewModel {
  const callId = typeof payload.callId === "string" ? payload.callId : "";
  if (callId.length === 0) return current;
  const stage = typeof payload.stage === "string" ? payload.stage : "chat";
  const startedAt = typeof payload.startedAt === "number" ? payload.startedAt : Date.now();
  const block: LiveThinkingBlockView = {
    callId,
    projectId: typeof payload.projectId === "string" ? payload.projectId : "",
    stage,
    role: typeof payload.role === "string" ? payload.role : "",
    feature: typeof payload.feature === "string" ? payload.feature : null,
    label: typeof payload.label === "string" && payload.label.length > 0 ? payload.label : stage,
    model: typeof payload.model === "string" ? payload.model : "",
    reasoningEffort: typeof payload.reasoningEffort === "string" ? payload.reasoningEffort : "off",
    status: "thinking",
    startedAt,
    elapsedMs: 0,
    reasoningText: "",
    reasoningTokens: 0,
    outputTokens: 0,
    expanded: true,
    userToggled: false,
  };
  const thinkingBlocks = current.thinkingBlocks
    .filter((item) => item.callId !== callId)
    .map((item) => (item.status !== "thinking" && !item.userToggled ? { ...item, expanded: false } : item));
  thinkingBlocks.push(block);
  const capped = thinkingBlocks.length > THINKING_BLOCK_CAP ? thinkingBlocks.slice(-THINKING_BLOCK_CAP) : thinkingBlocks;
  const stages = current.stages.map((item) => {
    if (item.stage !== stage || item.status !== "pending") return item;
    return { ...item, status: "running" as const, startedAt, completedAt: null, elapsedMs: 0 };
  });
  return recompute({ ...current, stages, thinkingBlocks: capped, timelineExpanded: current.timelineExpanded || true });
}

function applyDelta(current: LiveActivityViewModel, payload: Record<string, unknown>): LiveActivityViewModel {
  const callId = typeof payload.callId === "string" ? payload.callId : "";
  const textDelta = typeof payload.textDelta === "string" ? payload.textDelta : "";
  const elapsedMs = typeof payload.elapsedMs === "number" ? Math.max(0, payload.elapsedMs) : 0;
  if (callId.length === 0) return current;
  let found = false;
  const thinkingBlocks = current.thinkingBlocks.map((block) => {
    if (block.callId !== callId || block.status !== "thinking") return block;
    found = true;
    const outputChars = typeof payload.outputChars === "number" && Number.isFinite(payload.outputChars)
      ? Math.max(0, payload.outputChars)
      : block.outputChars;
    let reasoningText = block.reasoningText;
    if (textDelta.length > 0) {
      const combined = block.reasoningText + textDelta;
      if (combined.length > THINKING_TEXT_CAP) {
        const marker = "… [earlier thinking trimmed] …\n";
        reasoningText = marker + combined.slice(-(THINKING_TEXT_CAP - marker.length));
      } else {
        reasoningText = combined;
      }
    }
    return {
      ...block,
      reasoningText,
      elapsedMs,
      ...(outputChars !== undefined ? { outputChars } : {}),
    };
  });
  if (!found) return current;
  const stageName = typeof payload.stage === "string" ? payload.stage : "";
  const stages = current.stages.map((stage) =>
    stage.stage === stageName && stage.status === "running" ? { ...stage, elapsedMs } : stage,
  );
  return recompute({ ...current, stages, thinkingBlocks });
}

function applyCompleted(current: LiveActivityViewModel, payload: Record<string, unknown>): LiveActivityViewModel {
  const callId = typeof payload.callId === "string" ? payload.callId : "";
  if (callId.length === 0) return current;
  const status: LiveThinkingBlockView["status"] = payload.status === "failed" ? "failed" : "completed";
  const thinkingBlocks = current.thinkingBlocks.map((block): LiveThinkingBlockView => {
    if (block.callId !== callId) return block;
    const errorMessage = typeof payload.errorMessage === "string" ? payload.errorMessage : block.errorMessage;
    return {
      callId: block.callId,
      projectId: block.projectId,
      stage: block.stage,
      role: block.role,
      feature: block.feature,
      label: block.label,
      model: typeof payload.model === "string" ? payload.model : block.model,
      reasoningEffort: typeof payload.reasoningEffort === "string" ? payload.reasoningEffort : block.reasoningEffort,
      status,
      startedAt: block.startedAt,
      elapsedMs: typeof payload.elapsedMs === "number" ? Math.max(0, payload.elapsedMs) : block.elapsedMs,
      reasoningText: block.reasoningText,
      reasoningTokens: typeof payload.reasoningTokens === "number" ? payload.reasoningTokens : block.reasoningTokens,
      outputTokens: typeof payload.outputTokens === "number" ? payload.outputTokens : block.outputTokens,
      ...(block.outputChars !== undefined ? { outputChars: block.outputChars } : {}),
      expanded: block.expanded,
      userToggled: block.userToggled,
      ...(errorMessage ? { errorMessage } : {}),
    };
  });
  return recompute({ ...current, thinkingBlocks });
}

function applyFile(current: LiveActivityViewModel, payload: Record<string, unknown>): LiveActivityViewModel {
  const filePath = typeof payload.filePath === "string" ? payload.filePath : "";
  if (filePath.length === 0) return current;
  const file: LiveCreatedFileView = {
    projectId: typeof payload.projectId === "string" ? payload.projectId : "",
    stage: typeof payload.stage === "string" ? payload.stage : "planning",
    kind: typeof payload.kind === "string" ? payload.kind : "plan",
    filePath,
    relativePath: typeof payload.relativePath === "string" ? payload.relativePath : filePath,
    label: typeof payload.label === "string" ? payload.label : filePath,
    createdAt: typeof payload.createdAt === "number" ? payload.createdAt : Date.now(),
  };
  const without = current.createdFiles.filter((item) => item.filePath !== filePath);
  const createdFiles = [...without, file];
  const capped = createdFiles.length > CREATED_FILE_CAP ? createdFiles.slice(-CREATED_FILE_CAP) : createdFiles;
  return recompute({ ...current, createdFiles: capped });
}

function recompute(activity: LiveActivityViewModel): LiveActivityViewModel {
  const now = activity.activityNowMs > 0 ? activity.activityNowMs : Date.now();
  const totalElapsedMs = activity.stages.reduce((sum, stage) => {
    if (stage.status === "running" && stage.startedAt !== null) return sum + Math.max(0, now - stage.startedAt);
    return sum + (stage.elapsedMs ?? 0);
  }, 0);
  const activelyThinking = activity.thinkingBlocks.some((block) => block.status === "thinking");
  const autonomousRunning = activity.stages.some((stage) => stage.status === "running" && stage.stage !== "discovery");
  const isRunning = activelyThinking || autonomousRunning;
  return { ...activity, totalElapsedMs, isRunning };
}

function failLiveActivity(current: LiveActivityViewModel): LiveActivityViewModel {
  const stages = current.stages.map((stage) =>
    stage.status === "running"
      ? { ...stage, status: "failed" as const, completedAt: Date.now(), elapsedMs: stage.elapsedMs ?? 0 }
      : stage,
  );
  const thinkingBlocks = current.thinkingBlocks.map((block) =>
    block.status === "thinking" ? { ...block, status: "failed" as const } : block,
  );
  return recompute({ ...current, stages, thinkingBlocks });
}

function parseStages(raw: unknown): LiveStageView[] {
  const byName = new Map<string, LiveStageView>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isRecord(item) || typeof item.stage !== "string") continue;
      const status = stageStatus(item.status);
      byName.set(item.stage, {
        stage: item.stage,
        status,
        startedAt: numberOrNull(item.startedAt),
        completedAt: numberOrNull(item.completedAt),
        elapsedMs: numberOrNull(item.elapsedMs),
        ...(typeof item.attempt === "number" && item.attempt > 1 ? { attempt: item.attempt } : {}),
        ...(Array.isArray(item.earlier)
          ? {
              earlier: item.earlier.filter(isRecord).map((tried) => ({
                status: stageStatus(tried.status),
                startedAt: numberOrNull(tried.startedAt),
                completedAt: numberOrNull(tried.completedAt),
                elapsedMs: numberOrNull(tried.elapsedMs),
              })),
            }
          : {}),
      });
    }
  }
  return LIVE_STAGE_ORDER.map(
    (stage) =>
      byName.get(stage) ?? {
        stage,
        status: "pending" as const,
        startedAt: null,
        completedAt: null,
        elapsedMs: null,
      },
  );
}

function parseBlocks(raw: unknown, previous?: LiveActivityViewModel): LiveThinkingBlockView[] {
  if (!Array.isArray(raw)) return [];
  const prior = new Map((previous?.thinkingBlocks ?? []).map((block) => [block.callId, block]));
  const blocks: LiveThinkingBlockView[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.callId !== "string") continue;
    const kept = prior.get(item.callId);
    const status = item.status === "failed" ? "failed" : item.status === "thinking" ? "thinking" : "completed";
    const rawText = typeof item.reasoningText === "string" ? item.reasoningText : "";
    const text = rawText.length > THINKING_TEXT_CAP ? rawText.slice(-THINKING_TEXT_CAP) : rawText;
    blocks.push({
      callId: item.callId,
      projectId: typeof item.projectId === "string" ? item.projectId : "",
      stage: typeof item.stage === "string" ? item.stage : "chat",
      role: typeof item.role === "string" ? item.role : "",
      feature: typeof item.feature === "string" ? item.feature : null,
      label: typeof item.label === "string" ? item.label : "",
      model: typeof item.model === "string" ? item.model : "",
      reasoningEffort: typeof item.reasoningEffort === "string" ? item.reasoningEffort : "off",
      status,
      startedAt: typeof item.startedAt === "number" ? item.startedAt : 0,
      elapsedMs: typeof item.elapsedMs === "number" ? item.elapsedMs : 0,
      reasoningText: text,
      reasoningTokens: typeof item.reasoningTokens === "number" ? item.reasoningTokens : 0,
      outputTokens: typeof item.outputTokens === "number" ? item.outputTokens : 0,
      ...(typeof item.outputChars === "number" ? { outputChars: item.outputChars } : {}),
      ...(typeof item.errorMessage === "string" ? { errorMessage: item.errorMessage } : {}),
      expanded: kept?.userToggled ? kept.expanded : status === "thinking",
      userToggled: kept?.userToggled ?? false,
    });
  }
  return blocks.slice(-THINKING_BLOCK_CAP);
}

function parseFiles(raw: unknown): LiveCreatedFileView[] {
  if (!Array.isArray(raw)) return [];
  const files: LiveCreatedFileView[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item) || typeof item.filePath !== "string" || seen.has(item.filePath)) continue;
    seen.add(item.filePath);
    files.push({
      projectId: typeof item.projectId === "string" ? item.projectId : "",
      stage: typeof item.stage === "string" ? item.stage : "planning",
      kind: typeof item.kind === "string" ? item.kind : "plan",
      filePath: item.filePath,
      relativePath: typeof item.relativePath === "string" ? item.relativePath : item.filePath,
      label: typeof item.label === "string" ? item.label : item.filePath,
      createdAt: typeof item.createdAt === "number" ? item.createdAt : 0,
    });
  }
  return files.slice(-CREATED_FILE_CAP);
}

function stageStatus(value: unknown): LiveStageView["status"] {
  if (value === "running" || value === "completed" || value === "failed" || value === "pending") return value;
  return "pending";
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
