import { bindNameRegistry, bindTaskLeases, type ProjectStateDb } from "@ef-harness/db";
import type { RefLeaseManager } from "@ef-harness/git-engine";
import type { ProjectMergeQueue } from "@ef-harness/integrator";
import { HarnessRunEngine } from "@ef-harness/sandbox";
import { PersistedNameBoundaryGate } from "../sweep-guards/persisted-name-boundary-gate.js";
import { PostSweepBriefSymbolUpdater } from "../sweep-guards/post-sweep-brief-symbol-updater.js";
import type { ReferenceHit } from "../sweep-guards/types.js";
import { createProductionCodemodBackend } from "./codemod-backends.js";
import { HarnessRunSandbox } from "./harness-run-sandbox.js";
import type { SweepOrchestratorPorts, TaskRuntimePort, WorktreeSlotPoolPort } from "./ports.js";
import { readRepositoryHead } from "./repository-head.js";
import { SweepOrchestrator } from "./sweep-orchestrator.js";
import { TaskLeaseSweepAdapter } from "./task-lease-adapter.js";

export type SweepIntegrationSource = {
  integrationSha(): string;
};

export type WireSweepOrchestratorInput = {
  readonly state: ProjectStateDb;
  readonly engine: HarnessRunEngine;
  readonly tasks: TaskRuntimePort;
  readonly worktrees: WorktreeSlotPoolPort;
  readonly attemptId?: string;
  readonly integration?: SweepIntegrationSource;
  readonly refs?: RefLeaseManager;
  readonly repoPath?: string;
  readonly now?: () => number;
};

export function mergeQueueIntegrationSource(queue: ProjectMergeQueue): SweepIntegrationSource {
  return queue;
}

export function wireSweepOrchestrator(input: WireSweepOrchestratorInput): SweepOrchestrator {
  const names = bindNameRegistry(input.state);
  const refs = input.refs;
  if (refs && !input.repoPath) {
    throw new Error("ref lease CAS requires a repository path");
  }
  const gate = new PersistedNameBoundaryGate();
  const briefs = new PostSweepBriefSymbolUpdater({
    state: input.state,
    ...(input.now ? { now: input.now } : {}),
  });
  const ports: SweepOrchestratorPorts = {
    leases: new TaskLeaseSweepAdapter(bindTaskLeases(input.state), input.state),
    tasks: input.tasks,
    worktrees: input.worktrees,
    refs: refs
      ? {
          casUpdateRef: async (request) => {
            const repoPath = input.repoPath ?? "";
            const advanced = await refs.advanceRefCas({
              ref: request.ref,
              newSha: request.newSha,
              expectedOldSha: await readRepositoryHead(repoPath),
            });
            return { updated: advanced.ok };
          },
        }
      : {
          casUpdateRef: async () => ({ updated: false }),
        },
    sandbox: new HarnessRunSandbox(input.engine, input.attemptId ?? "sweep"),
    codemods: createProductionCodemodBackend(),
    names: {
      preservedPersistedNames(kept) {
        const conflicts = names.detectRouteShadowing();
        const hits: ReferenceHit[] = kept.map((name, index) => ({
          filePath: "schema/state.sql",
          line: index + 1,
          column: 1,
          matchedText: name,
          variant: name,
          zone: "zone2_persisted",
          persistedKind: "sql_table",
          contextSnippet: name,
        }));
        const decision = gate.evaluate({
          hitsByZone: {
            zone1_internal: [],
            zone2_persisted: hits,
            immutable_migration: [],
          },
        });
        if (conflicts.length > 0 && decision.zone2Hits.length === 0) return [];
        return decision.defaultDecision === "preserve" ? kept : [];
      },
    },
    briefs: {
      applySymbolMap(update) {
        return briefs.applyToReadyAndBlocked({
          sweepId: update.sweepId,
          pathMappings: update.pathMappings,
          symbolMappings: update.symbolMappings,
          persistedExclusions: update.persistedExclusions,
        });
      },
    },
  };
  if (input.integration) {
    const head = input.integration.integrationSha();
    if (head.length === 0) {
      throw new Error("integration head is empty");
    }
  }
  return new SweepOrchestrator({ ports });
}
