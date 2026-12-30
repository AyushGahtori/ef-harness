import type { ProjectStateDb } from "@ef-harness/db";
import fs from "node:fs";
import type { PatchSection } from "@ef-harness/shared-contracts";
import type { GovernorSection, NeedsSection } from "@ef-harness/shared-contracts";
import type { SqlDb } from "./databases.js";
import { readBrownfieldXray } from "../brownfield/xray-service.js";
import { readBoardProjection } from "../cockpit/board-projection.js";
import type { BuildCoordinator } from "../execution/build-coordinator.js";
import { listProjectAssumptions } from "../execution/worker-tools.js";
import { ownerQuestions } from "../pipeline/owner-answers.js";
import type { PipelineOrchestrator } from "../pipeline/pipeline-orchestrator.js";
import type { ActiveProjectRuntime, ActiveProjectSummary } from "../project/project-runtime.js";
import { readCombinationSnapshot } from "../rpc/combination-snapshot.js";
import type { SteeringHandler } from "../steering/steering-handler.js";

/** What the section builders read for one project. */
export interface SectionSources {
  readonly runtime: ActiveProjectRuntime;
  readonly summary: ActiveProjectSummary | null;
  readonly boardDb: SqlDb;
  readonly sectionDb: SqlDb;
  readonly coordinator: BuildCoordinator;
  readonly orchestrator: PipelineOrchestrator;
  readonly steering: SteeringHandler;
  readonly models: () => unknown;
  readonly git: (workspaceDir: string) => Promise<unknown>;
}

export function projectSection(summary: ActiveProjectSummary | null): unknown {
  if (!summary) return null;
  return {
    projectId: summary.projectId,
    workItemId: summary.workItemId,
    workspaceDir: summary.workspaceDir,
    title: summary.title,
    phase: summary.phase,
    stateDbPath: summary.stateDbPath,
    turnCount: summary.turnCount,
    hasActiveCard: summary.hasActiveCard,
    ...(fs.existsSync(summary.workspaceDir) ? {} : { folderMissing: true }),
  };
}

/** Set when a message asking for a change of a built app failed, so no screen keeps saying the build is complete. */
export const META_LAST_CHANGE_FAILED = "last_change_failed";

/** What the last finished build may be called, kept so a restart does not lose it. */
export const META_APP_STATE = "built_app_state";

export function workSection(orchestrator: PipelineOrchestrator, coordinator: BuildCoordinator, stateDb: Pick<ProjectStateDb, "getMeta">): unknown {
  return {
    ...appStateOf(stateDb),
    ...(!coordinator.isRunning && stateDb.getMeta(META_LAST_CHANGE_FAILED) === "true" ? { lastChange: "failed" } : {}),
    planning: orchestrator.isRunning(),
    building: coordinator.isRunning,
    lastBuild: coordinator.lastRunResult?.status ?? null,
  };
}

function appStateOf(stateDb: Pick<ProjectStateDb, "getMeta">): { app?: string } {
  const state = stateDb.getMeta(META_APP_STATE);
  return state === "ready" || state === "untried" || state === "issues" ? { app: state } : {};
}

/** The governor only measures the computer while a build runs; outside one there is nothing to report. */
export function governorSection(coordinator: BuildCoordinator): GovernorSection {
  const live = coordinator.isRunning ? coordinator.liveCapacity : null;
  return {
    level: live?.pressure ?? null,
    thinkingCap: live?.thinkingCap ?? null,
    executionCap: live?.executionCap ?? null,
  };
}

/** Open questions plus permission requests of coding tools that are running now. */
export function needsSection(runtime: ActiveProjectRuntime, coordinator: BuildCoordinator): NeedsSection {
  return {
    questions: ownerQuestions(runtime.stateDb).map((item) => ({
      id: item.id,
      number: item.number,
      kind: item.kind,
      question: item.question,
    })),
    permissions: [...coordinator.permissionRelays.values()].flatMap((relay) => relay.pendingCards()),
  };
}

export function assumptionsSection(stateDb: ProjectStateDb): unknown {
  return listProjectAssumptions(stateDb, 50);
}

export function auditProofSection(stateDb: ProjectStateDb): unknown {
  const safeCount = (sql: string): number => {
    try {
      const row = stateDb.writer.all(sql, [])[0] as { c?: number } | undefined;
      return Number(row?.c ?? 0);
    } catch {
      return 0;
    }
  };
  return {
    appState: stateDb.getMeta(META_APP_STATE) ?? null,
    kbSearchesRecorded: safeCount("SELECT COUNT(*) AS c FROM search_reads"),
    cachedChecksPassed: safeCount("SELECT COUNT(*) AS c FROM verification_cache WHERE passed = 1"),
    assumptionsOpen: safeCount("SELECT COUNT(*) AS c FROM assumptions WHERE status = 'open'"),
    assumptionsEscalated: safeCount("SELECT COUNT(*) AS c FROM assumptions WHERE status = 'escalated'"),
  };
}

export async function buildPatchSection(sources: SectionSources, section: PatchSection): Promise<unknown> {
  const { runtime, coordinator, orchestrator } = sources;
  switch (section) {
    case "project":
      return projectSection(sources.summary);
    case "plan":
      return orchestrator.planSnapshotSection(runtime);
    case "planPreview":
      return orchestrator.planPreviewSnapshotSection(runtime);
    case "board":
      return readBoardProjection(sources.boardDb, coordinator.boardLive(runtime.projectId));
    case "work":
      return workSection(orchestrator, coordinator, runtime.stateDb);
    case "runtime":
      return coordinator.runtimeSnapshotSection(runtime);
    case "governor":
      return governorSection(coordinator);
    case "inbox":
      return needsSection(runtime, coordinator);
    case "models":
      return sources.models();
    case "steering":
      return sources.steering.steeringSnapshotSection(runtime);
    case "combination":
      return readCombinationSnapshot(sources.sectionDb, runtime.projectId);
    case "git":
      return runtime.workspaceDir ? await sources.git(runtime.workspaceDir) : null;
    case "xray":
      return readBrownfieldXray(runtime.stateDb);
    case "assumptions":
      return assumptionsSection(runtime.stateDb);
    case "auditProof":
      return auditProofSection(runtime.stateDb);
  }
}
