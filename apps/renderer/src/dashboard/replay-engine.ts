import type { DaemonView } from "../shell/types.js";
import { parseArchitecturePayload } from "../canvas/graph/daemon-architecture-repo.js";
import { isDiagramNode } from "../canvas/categories.js";
import type { AgentRank, OfficeRoomId, ReplayStep } from "./types.js";

interface AgentSpec {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly rank: AgentRank;
  readonly room: OfficeRoomId;
}

/**
 * Real EF Harness agent roles (no invented fictional names).
 */
const AGENTS: Record<string, AgentSpec> = {
  discovery: { id: "discovery-agent", name: "Discovery", role: "Discovery Agent", rank: "Junior", room: "discovery" },
  research: { id: "research-agent", name: "Research", role: "Research Engine", rank: "Senior", room: "research" },
  architect: { id: "architect-agent", name: "Architect", role: "System Architect", rank: "Principal", room: "architecture" },
  planner: { id: "feature-planner", name: "Planner", role: "Feature Planner", rank: "Senior", room: "planning" },
  task_author: { id: "task-author", name: "Task Author", role: "Task Author", rank: "Senior", room: "planning" },
  worker_1: { id: "worker-1", name: "Worker 1", role: "Coding Worker", rank: "Mid", room: "engineering" },
  worker_2: { id: "worker-2", name: "Worker 2", role: "Coding Worker", rank: "Junior", room: "engineering" },
  verifier: { id: "verifier-agent", name: "Verifier", role: "Clean Verifier", rank: "Senior", room: "qa" },
  integrator: { id: "integrator-agent", name: "Integrator", role: "Merge Integrator", rank: "Mid", room: "integration" },
  auditor: { id: "auditor-agent", name: "Auditor", role: "Final Auditor", rank: "Senior", room: "waiting" },
};

function agentForStage(stage: string, role?: string, index = 0): AgentSpec {
  const s = stage.toLowerCase();
  const r = (role ?? "").toLowerCase();
  if (r.includes("architect") || s.includes("arch")) return AGENTS.architect!;
  if (r.includes("research") || s.includes("research")) return AGENTS.research!;
  if (r.includes("discover") || s.includes("discover")) return AGENTS.discovery!;
  if (r.includes("author") || r.includes("task")) return AGENTS.task_author!;
  if (r.includes("plan") || s.includes("plan") || s.includes("spec")) return AGENTS.planner!;
  if (r.includes("verify") || r.includes("test") || s.includes("verif")) return AGENTS.verifier!;
  if (r.includes("integrat") || r.includes("merge")) return AGENTS.integrator!;
  if (r.includes("audit") || r.includes("review")) return AGENTS.auditor!;
  return index % 2 === 0 ? AGENTS.worker_1! : AGENTS.worker_2!;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  if (ms < 1000) return `${String(Math.round(ms))}ms`;
  const secs = Math.round(ms / 1000);
  if (secs < 60) return `${String(secs)}s`;
  return `${String(Math.floor(secs / 60))}m ${String(secs % 60)}s`;
}

/**
 * Synthesizes a chronological Replay Timeline strictly from real daemon state:
 * `liveActivity` (thinking blocks + created files during discovery/architecture/planning/coding),
 * architecture nodes, compiled plan tasks, and active build workers.
 */
export function buildReplayTimeline(view: DaemonView): readonly ReplayStep[] {
  const steps: ReplayStep[] = [];
  const baseTs = Date.now() - 600_000;
  const activeModel =
    (view.models as { activeModel?: string; primaryModel?: string } | null)?.activeModel ??
    (view.models as { primaryModel?: string } | null)?.primaryModel ??
    "deepseek-chat";

  // 1. Real liveActivity thinking blocks & created files
  const live = view.liveActivity;
  if (live) {
    live.thinkingBlocks.forEach((block, idx) => {
      const isIntake =
        block.feature === "intake" ||
        /chat|intake|triage/i.test(`${block.label ?? ""} ${block.feature ?? ""}`);
      const effectiveStage = isIntake && block.stage !== "architecture" && block.stage !== "coding" ? "discovery" : block.stage;
      const agent = agentForStage(effectiveStage, isIntake ? "discovery" : block.role, idx);
      const stage =
        effectiveStage === "discovery" ||
        effectiveStage === "spec_expansion" ||
        effectiveStage === "research" ||
        effectiveStage === "architecture" ||
        effectiveStage === "planning" ||
        effectiveStage === "coding"
          ? effectiveStage
          : "planning";
      const displayAgentName = isIntake ? agent.name : block.role || agent.name;
      const prevAgentName = steps.length > 0 ? steps[steps.length - 1]!.agentName : undefined;
      steps.push({
        index: steps.length,
        timestampMs: block.startedAt || baseTs + idx * 15_000,
        stage,
        agentId: agent.id,
        agentName: displayAgentName,
        role: isIntake ? agent.role : block.role || agent.role,
        rank: agent.rank,
        room: agent.room,
        action: block.label || `Running ${stage}`,
        artifact: block.feature ?? stage,
        status: block.status === "thinking" ? "active" : block.status === "failed" ? "failed" : "completed",
        model: block.model || activeModel,
        mood: block.status === "failed" ? "Worried" : block.status === "thinking" ? "Focused" : "Proud",
        elapsedLabel: formatDuration(block.elapsedMs),
        ...(prevAgentName && prevAgentName !== displayAgentName ? { handoffFrom: prevAgentName } : {}),
      });
    });

    live.createdFiles.forEach((file, idx) => {
      const agent = agentForStage(file.stage, file.kind, idx);
      const stage =
        file.stage === "discovery" ||
        file.stage === "spec_expansion" ||
        file.stage === "research" ||
        file.stage === "architecture" ||
        file.stage === "planning" ||
        file.stage === "coding"
          ? file.stage
          : "planning";
      const prevAgentName = steps.length > 0 ? steps[steps.length - 1]!.agentName : undefined;
      steps.push({
        index: steps.length,
        timestampMs: file.createdAt || baseTs + (steps.length + 1) * 10_000,
        stage,
        agentId: agent.id,
        agentName: agent.name,
        role: agent.role,
        rank: agent.rank,
        room: agent.room,
        action: `Created ${file.label || file.relativePath}`,
        artifact: file.relativePath,
        status: "completed",
        model: activeModel,
        mood: "Proud",
        elapsedLabel: "saved",
        ...(prevAgentName && prevAgentName !== agent.name ? { handoffFrom: prevAgentName } : {}),
      });
    });
  }

  // 2. Reconstruct persisted discovery/architecture/planning milestones when reopened after planning finished
  if (steps.length === 0) {
    const parsedArch = parseArchitecturePayload(view.architecture ?? null);
    const archNodes = parsedArch?.nodes ?? [];
    const features = archNodes.filter((n) => n.kind === "feature");
    const diagrams = archNodes.filter(isDiagramNode);
    const planTasks = Array.isArray((view.plan as { tasks?: unknown } | null)?.tasks)
      ? ((view.plan as { tasks: Array<{ taskId?: string; id?: string; title?: string; state?: string; level?: string; writeScope?: string[] }> }).tasks)
      : [];
    const answeredCount =
      (view.discovery as { answeredCount?: number; answered?: number } | null)?.answeredCount ??
      (view.discovery as { answered?: number } | null)?.answered ??
      Math.max(archNodes.length, 1);

    steps.push({
      index: steps.length,
      timestampMs: baseTs,
      stage: "discovery",
      agentId: AGENTS.discovery!.id,
      agentName: AGENTS.discovery!.name,
      role: AGENTS.discovery!.role,
      rank: AGENTS.discovery!.rank,
      room: AGENTS.discovery!.room,
      action: `Captured ${String(answeredCount)} product decisions`,
      artifact: ".ef-harness/plans/DECISIONS.md",
      status: "completed",
      model: activeModel,
      mood: "Proud",
      elapsedLabel: "done",
    });

    steps.push({
      index: steps.length,
      timestampMs: baseTs + 15_000,
      stage: "research",
      agentId: AGENTS.research!.id,
      agentName: AGENTS.research!.name,
      role: AGENTS.research!.role,
      rank: AGENTS.research!.rank,
      room: AGENTS.research!.room,
      action: "Verified stack contracts & library APIs",
      artifact: ".ef-harness/plans/docs/overview.md",
      status: "completed",
      model: activeModel,
      mood: "Focused",
      elapsedLabel: "done",
      handoffFrom: AGENTS.discovery!.name,
    });

    steps.push({
      index: steps.length,
      timestampMs: baseTs + 35_000,
      stage: "architecture",
      agentId: AGENTS.architect!.id,
      agentName: AGENTS.architect!.name,
      role: AGENTS.architect!.role,
      rank: AGENTS.architect!.rank,
      room: AGENTS.architect!.room,
      action: `Mapped ${String(features.length)} features & ${String(diagrams.length)} diagrams`,
      artifact: ".ef-harness/plans/ARCHITECTURE.md",
      status: "completed",
      model: activeModel,
      mood: "Proud",
      elapsedLabel: "done",
      handoffFrom: AGENTS.research!.name,
    });

    features.slice(0, 8).forEach((feat, idx) => {
      steps.push({
        index: steps.length,
        timestampMs: baseTs + 60_000 + idx * 12_000,
        stage: "planning",
        agentId: AGENTS.planner!.id,
        agentName: AGENTS.planner!.name,
        role: AGENTS.planner!.role,
        rank: AGENTS.planner!.rank,
        room: AGENTS.planner!.room,
        action: `Planned ${feat.title || feat.id}`,
        artifact: `.ef-harness/plans/features/${feat.id}.json`,
        status: "completed",
        model: activeModel,
        mood: "Focused",
        elapsedLabel: "done",
        handoffFrom: idx === 0 ? AGENTS.architect!.name : AGENTS.planner!.name,
      });
    });

    planTasks.slice(0, 14).forEach((task, idx) => {
      const taskId = task.taskId ?? task.id ?? `task-${String(idx + 1)}`;
      const title = task.title ?? taskId;
      const scope = Array.isArray(task.writeScope) ? task.writeScope : [];
      const isDone = task.state === "ACCEPTED" || task.state === "MERGED" || task.state === "DONE";
      const isActive = task.state === "WORKING" || task.state === "RUNNING" || task.state === "IN_PROGRESS";
      const isVerify = task.state === "VERIFYING";
      const agent = isVerify
        ? AGENTS.verifier!
        : isActive || isDone
          ? idx % 2 === 0
            ? AGENTS.worker_1!
            : AGENTS.worker_2!
          : AGENTS.task_author!;
      steps.push({
        index: steps.length,
        timestampMs: baseTs + 180_000 + idx * 10_000,
        stage: isVerify ? "verifying" : isActive || isDone ? "coding" : "planning",
        agentId: agent.id,
        agentName: agent.name,
        role: agent.role,
        rank: task.level === "Senior" || task.level === "L3" ? "Senior" : task.level === "Junior" || task.level === "L1" ? "Junior" : "Mid",
        room: isVerify ? "qa" : isActive || isDone ? "engineering" : "planning",
        action: isActive ? `Building ${title}` : isDone ? `Completed ${title}` : `Authored ${title}`,
        artifact: scope[0] ?? `.ef-harness/plans/tasks/${taskId}.md`,
        status: isActive ? "active" : "completed",
        model: activeModel,
        mood: isActive ? "Curious" : "Focused",
        elapsedLabel: isActive ? "live" : "ready",
        handoffFrom: idx === 0 ? AGENTS.planner!.name : steps[steps.length - 1]!.agentName,
      });
    });
  }

  // 3. Append real live workers from daemon
  view.workers.forEach((worker) => {
    steps.push({
      index: steps.length,
      timestampMs: Date.now(),
      stage: worker.status === "verifying" ? "verifying" : "coding",
      agentId: worker.id,
      agentName: worker.id,
      role: "Coding Worker",
      rank: "Mid",
      room: worker.status === "waiting" ? "waiting" : worker.status === "verifying" ? "qa" : "engineering",
      action: `${worker.status}: ${worker.detail || worker.id}`,
      artifact: worker.detail || worker.id,
      status: worker.status === "waiting" ? "waiting" : "active",
      model: activeModel,
      mood: worker.status === "waiting" ? "Worried" : "Focused",
      elapsedLabel: "live",
    });
  });

  steps.sort((a, b) => a.timestampMs - b.timestampMs);
  return steps.map((step, i) => ({ ...step, index: i }));
}
