/** PlanningStage: the main planning run. */

import { RUNTIME_LIMITS } from "../config/runtime-limits.js";
import path from "node:path";
import {
  DeterministicGraphCompiler,
  FeaturePlanDatabase,
  FeaturePlanError,
  FeaturePlanningSession,
  MasterPlanOrchestrator,
  PaperworkBudgetEnvelopeAllocator,
  Phase0RecipeGenerator,
  TraceabilitySqlGate,
  buildOwnershipMap,
  type CompilationInput,
  type CurrencyKind,
  type FeaturePlanDocument,
  type MasterPlanFeatureInput,
  type MasterPlanRequest,
  type SealReceipt,
} from "@ef-harness/planner";
import { repairParallelWriteScopes, syncFeaturePlanWriteScopes } from "./feature-plan-guard.js";
import type {
  CompiledTaskSummary,
  LeafTaskPlanSummary,
  PlanningStage,
  PlanningStageInput,
  PlanningStageResult,
  TraceabilityVerificationSummary,
  WorkerBrief,
} from "./planning-stage.js";
import {
  buildFeatureArchitectureContext,
  cachedFeatureStillMatches,
  collectSettled,
  DEFAULT_ROSTER,
  defaultWaveTokenBudget,
  resolveLeafTaskBound,
  resolvePlanningDeadlineMs,
  sha256Hex,
  toPlannerRequirementInput,
  toSafeMicroUsd,
  toTouchTags,
  upstreamFeaturesOf,
  verifyCrossWaveConsistency,
} from "./planning-stage-support.js";
import {
  createRequirementGroupIdAllocator,
  expandRequirementIds,
  isOversizeRefusal,
  synthesizeLeafTasks,
  toGroupedRequirement,
} from "./planning-leaf-tasks.js";

export async function run(
  self: PlanningStage,
  input: PlanningStageInput,
): Promise<PlanningStageResult> {
  const projectId = input.projectId ?? self.stateDb.projectId;
  const projectKind = input.projectKind ?? "web_saas";
  self.deterministicFallbackCount = 0;
  const createdAt = self.now();
  const compiledAt = new Date(createdAt).toISOString();
  const planEpoch = input.planEpoch ?? 1;
  const currency: CurrencyKind = input.currency ?? "usd";
  const totalUnits = input.totalBudgetUnits ?? 20_000_000n;
  const waveTokenBudget =
    input.waveTokenBudget ?? defaultWaveTokenBudget(input.requirements.length);
  const parallelism = input.parallelism ?? { ...RUNTIME_LIMITS.planningParallelism };
  const maxLeafTasksTotal = resolveLeafTaskBound(input.maxLeafTasksTotal, self.maxLeafTasksTotal);
  const planningDeadlineMs = resolvePlanningDeadlineMs(
    input.planningDeadlineMs,
    self.planningDeadlineMs,
  );
  const deadlineAt = createdAt + planningDeadlineMs;

  const recipeGenerator = new Phase0RecipeGenerator();
  const existingRepo = input.existingRepo;
  const phase0Plan = recipeGenerator.generate({
    projectKind,
    ...(existingRepo ? { brownfield: true } : {}),
    database: input.architecture?.database ?? true,
    auth: input.architecture?.auth ?? false,
  });
  const phase0Recipes = phase0Plan.recipes;

  const masterPlanBudget = new PaperworkBudgetEnvelopeAllocator();
  const orchestrator = new MasterPlanOrchestrator({
    recipes: recipeGenerator,
    budgets: masterPlanBudget,
    clock: () => createdAt,
  });

  const masterFeatures: MasterPlanFeatureInput[] = input.features.map((feature) => {
    const reqCount = input.requirements.filter((req) => req.featureId === feature.id).length;
    return {
      id: feature.id,
      title: feature.title,
      dependsOn: [...(feature.dependsOn ?? [])],
      ...(feature.active !== undefined ? { active: feature.active } : {}),
      ...(feature.verticalSlice !== undefined ? { verticalSlice: feature.verticalSlice } : {}),
      specItems: Math.max(1, reqCount),
      screens: Math.max(
        feature.screens?.length ?? 0,
        feature.surface === "api" || feature.surface === "cli" ? 0 : 1,
      ),
      endpoints: feature.endpoints?.length ?? 0,
    };
  });

  // The ownership map runs before the wave schedule: its cross-feature edges decide the waves, so
  // foundation features (store, envelope, session) land ahead of everyone who uses them.
  const activeFeatures = input.features.filter((feature) => feature.active !== false);
  const ownershipFeatures = activeFeatures.map((feature) => ({
    id: feature.id,
    dependsOn: [...(feature.dependsOn ?? [])],
  }));
  const ownership = buildOwnershipMap({
    features: ownershipFeatures,
    contracts: (input.contracts ?? []).map((contract) => ({
      id: contract.id,
      producer: contract.featureId,
      consumers: [...(contract.consumers ?? [])],
      route: contract.route,
      ...(contract.method !== undefined ? { method: contract.method } : {}),
      ...(contract.schemaText !== undefined ? { schemaText: contract.schemaText } : {}),
    })),
    entities: (input.entities ?? []).map((entity) => ({
      id: entity.id,
      table: entity.table ?? entity.title,
      owner: entity.featureId,
    })),
    routes: activeFeatures.flatMap((feature) =>
      (feature.endpoints ?? []).map((endpoint) => ({
        route: endpoint.path,
        method: endpoint.method,
        owner: feature.id,
      })),
    ),
  });
  if (ownership.duplicates.length > 0) {
    const lines = ownership.duplicates.map(
      (duplicate) =>
        `${duplicate.kind} ${duplicate.key} is claimed by ${duplicate.owners.join(" and ")}`,
    );
    return {
      ok: false,
      status: "rejected",
      projectId,
      reason: "ownership_conflict",
      message: `Two features own the same thing: ${lines.join("; ")}. Give each endpoint, entity and contract exactly one owner.`,
      masterPlan: null,
      phase0Recipes,
      featureArchitectures: null,
      traceability: null,
      compilation: null,
      errors: lines,
    };
  }
  self.ownershipMap = ownership;

  const masterRequest: MasterPlanRequest = {
    featureEdges: ownership.featureEdges.map((edge) => ({ from: edge.from, to: edge.to })),
    projectId,
    architecture: {
      schema: "system-architect@1",
      projectId,
      projectKind,
      featureIds: input.features.filter((f) => f.active !== false).map((f) => f.id),
      database: input.architecture?.database ?? true,
      auth: input.architecture?.auth ?? false,
      ...(existingRepo ? { brownfield: true } : {}),
    },
    features: masterFeatures,
    budget: {
      currency,
      totalUnits,
    },
    parallelism,
    createdAt,
  };

  const masterPlan = orchestrator.plan(masterRequest);

  const planningBucket = masterPlan.allocation.buckets[0]?.key ?? "phase0";
  const requestedPaperworkUnits = input.plannedPaperworkUnits ?? 10_000n;
  const admitDecision = masterPlanBudget.admit({
    bucket: planningBucket,
    envelope: "planning",
    amountUnits: requestedPaperworkUnits,
    callClass: "mandatory_planning",
  });
  if (!admitDecision.admitted) {
    return {
      ok: false,
      status: "rejected",
      projectId,
      reason: "paperwork_budget_exceeded",
      message: `Planning paperwork ${String(requestedPaperworkUnits)} exceeds cap (${admitDecision.reason}).`,
      masterPlan,
      phase0Recipes,
      featureArchitectures: null,
      traceability: null,
      compilation: null,
      errors: [admitDecision.reason],
    };
  }

  self.commitMasterPlanIdempotent(masterPlan);
  self.storeOwnershipNode(ownership, masterPlan);

  const plannedWaves =
    masterPlan.waves.length > 0
      ? masterPlan.waves
      : [
          {
            index: 1,
            featureIds: input.features.filter((f) => f.active !== false).map((f) => f.id),
          },
        ];
  const waveIndexByFeature = new Map<string, number>();
  for (const wave of plannedWaves) {
    for (const fid of wave.featureIds) waveIndexByFeature.set(fid, wave.index);
  }
  const wave1Ids = new Set(plannedWaves.flatMap((wave) => wave.featureIds));
  const wave1Specs = [...input.features]
    .filter((feature) => wave1Ids.has(feature.id))
    .sort((a, b) => (waveIndexByFeature.get(a.id) ?? 1) - (waveIndexByFeature.get(b.id) ?? 1));
  const perFeatureLeafBound = resolveLeafTaskBound(
    input.maxLeafTasksPerFeature ?? self.maxLeafTasksPerFeature,
    Math.max(1, Math.floor(maxLeafTasksTotal / Math.max(1, wave1Specs.length))),
  );
  if (self.deadlineReached(deadlineAt)) {
    return self.deadlineFailure({
      projectId,
      masterPlan,
      phase0Recipes,
      featureArchitectures: null,
      planningDeadlineMs,
      stage: "before feature architecture synthesis",
    });
  }
  const leafSynthesis = synthesizeLeafTasks({
    features: wave1Specs,
    requirements: input.requirements,
    perFeatureLeafBound,
    maxLeafTasksTotal,
  });
  const wave1ArchResult = await self.synthesizeWaveArchitectures(
    plannedWaves,
    wave1Specs,
    input.requirements,
    input.contracts ?? [],
    input.architecture,
    waveTokenBudget,
  );
  if (
    wave1ArchResult &&
    (!wave1ArchResult.persisted || wave1ArchResult.drafted.status !== "accepted")
  ) {
    const reasons = wave1ArchResult.drafted.issues.map(
      (issue) => `${issue.code}: ${issue.message}`,
    );
    const isBudget = wave1ArchResult.drafted.issues.some(
      (issue) => issue.code === "paperwork_budget",
    );
    return {
      ok: false,
      status: "rejected",
      projectId,
      reason: isBudget ? "paperwork_budget_exceeded" : "feature_architecture_rejected",
      message: reasons.join("; ") || "Feature architecture failed consistency checks.",
      masterPlan,
      phase0Recipes,
      featureArchitectures: wave1ArchResult,
      traceability: null,
      compilation: null,
      errors: reasons,
    };
  }
  if (self.deadlineReached(deadlineAt)) {
    return self.deadlineFailure({
      projectId,
      masterPlan,
      phase0Recipes,
      featureArchitectures: wave1ArchResult,
      planningDeadlineMs,
      stage: "before requirement slicing",
    });
  }

  const featureDb = FeaturePlanDatabase.fromState(self.stateDb);
  const preservedFeatureEdges = self.snapshotFeatureEdges(wave1Specs.map((f) => f.id));
  const featurePlans: FeaturePlanDocument[] = [];
  const sealReceipts: SealReceipt[] = [];
  const workerBriefsByTask = new Map<string, WorkerBrief>();
  const model = self.resolveFeatureModel(input.featureModel, {
    features: [...input.features]
      .map((feature) => ({ id: feature.id, title: feature.title }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    contracts: [...(input.contracts ?? [])]
      .map((c) => ({
        id: c.id,
        title: c.title,
        featureId: c.featureId,
        route: c.route,
        schemaName: c.schemaName,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    entities: [...(input.entities ?? [])]
      .map((e) => ({ id: e.id, title: e.title, featureId: e.featureId }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    limits: { minFiles: 1, maxFiles: 5, maxBehaviors: 6, integrationSlot: "096" },
  });
  // Group ids are planner-internal: they never replace a requirement spec, they only let one leaf
  // task implement several specs. The member map restores per-requirement traceability below.
  const memberIdsByRequirementGroup = new Map<string, readonly string[]>();
  const allocateRequirementGroupId = createRequirementGroupIdAllocator(
    new Set([
      ...input.features.map((feature) => feature.id),
      ...input.requirements.map((requirement) => requirement.id),
    ]),
  );

  const featureSpecById = new Map(wave1Specs.map((spec) => [spec.id, spec]));
  const architectureFacts = self.readArchitectureFacts();
  const ownershipMap = self.ownershipMap;
  /** Names each planned feature makes public; later waves read them as upstream exports. */
  const exportsByFeature = new Map<string, readonly string[]>();
  const MAX_PARALLEL_FEATURE_PLANS = 3;
  try {
    for (const wave of plannedWaves) {
      const seenFeatureIds = new Set<string>();
      const waveSpecs = wave.featureIds.flatMap((fid) => {
        if (seenFeatureIds.has(fid)) return [];
        seenFeatureIds.add(fid);
        const spec = featureSpecById.get(fid);
        return spec ? [spec] : [];
      });
      for (let offset = 0; offset < waveSpecs.length; offset += MAX_PARALLEL_FEATURE_PLANS) {
        const batch = waveSpecs.slice(offset, offset + MAX_PARALLEL_FEATURE_PLANS);
        const batchPayloads = batch.map((feature) => {
          const featureLeaves = leafSynthesis.leavesByFeature.get(feature.id) ?? [];
          const reqs = featureLeaves.map((leaf, index) => {
            const groupId = allocateRequirementGroupId();
            memberIdsByRequirementGroup.set(
              groupId,
              leaf.requirements.map((requirement) => requirement.id),
            );
            return toPlannerRequirementInput(
              toGroupedRequirement(feature, groupId, index + 1, featureLeaves.length, leaf),
              feature,
            );
          });
          const contracts = (input.contracts ?? [])
            .filter((c) => c.featureId === feature.id)
            .map((c) => ({
              id: c.id,
              title: c.title,
              entryPoint: c.entryPoint,
              schemaName: c.schemaName,
              route: c.route,
              ...(c.schemaText !== undefined ? { schemaText: c.schemaText } : {}),
              ...(c.method !== undefined ? { method: c.method } : {}),
              ...(c.responseType !== undefined ? { responseType: c.responseType } : {}),
              ...(c.requestType !== undefined ? { requestType: c.requestType } : {}),
              ...(c.statuses !== undefined ? { statuses: c.statuses } : {}),
            }));
          const entities = (input.entities ?? [])
            .filter((e) => e.featureId === feature.id)
            .map((e) => ({
              id: e.id,
              title: e.title,
              touches: toTouchTags(e.touches ?? []),
              ...(e.table !== undefined ? { table: e.table } : {}),
              ...(e.columns !== undefined ? { columns: e.columns } : {}),
            }));
          const architectureContext = buildFeatureArchitectureContext({
            feature,
            contracts: input.contracts ?? [],
            facts: architectureFacts,
            upstream: upstreamFeaturesOf(feature, ownershipMap),
            exportsByFeature,
          });
          return { feature, reqs, contracts, entities, architectureContext };
        });

        const batchAbort = new AbortController();
        self.planningAbort = batchAbort;
        const batchWork = batchPayloads.map(
          async ({ feature, reqs, contracts, entities, architectureContext }) => {
            const cached = input.cachedPlanning?.completedFeatures?.[feature.id];
            if (cached && cachedFeatureStillMatches(cached)) {
              self.rehydrateHiddenChecks(featureDb, feature.id, cached.hiddenChecks);
              self.onLog?.("info", "planning.feature.resumed_from_checkpoint", {
                featureId: feature.id,
              });
              self.writeFeaturePlanFile(feature.id, cached.featurePlan);
              return {
                planDoc: cached.featurePlan,
                receipt: cached.sealReceipt,
                briefs: cached.workerBriefs,
              };
            }
            const session = new FeaturePlanningSession(featureDb);
            // LLM calls run concurrently. SQLite writes stay inside FeaturePlanDatabase.transaction,
            // which is synchronous, so the batch does not hold a lock across the model round-trip.
            const receipt = await session.planAndSeal({
              featureId: feature.id,
              featureTitle: feature.title,
              architecture: {
                schema: "feature-architect@1",
                featureId: feature.id,
                passed: true,
                failures: [],
              },
              architectureContext,
              requirements: reqs,
              contracts,
              entities,
              roster: DEFAULT_ROSTER,
              buildWorker: { family: "planner-family", model: "planner-senior" },
              model,
              now: createdAt,
              worktree: self.workspaceDir,
            });
            session.beginGraphCompile(createdAt + 1);
            const planDoc = session.currentPlan();
            exportsByFeature.set(
              feature.id,
              [
                ...new Set(
                  [...planDoc.tasks, planDoc.integration].flatMap((task) => [
                    ...(task.exports ?? []),
                  ]),
                ),
              ].sort(),
            );
            const briefs = [...planDoc.tasks, planDoc.integration].map(
              (task) => [task.id, session.authorizeWorker(task.id)] as const,
            );
            input.onFeatureCompleted?.(feature.id, {
              completedAt: self.now(),
              featurePlan: planDoc,
              sealReceipt: receipt,
              workerBriefs: briefs.map((brief) => [brief[0], brief[1]] as const),
              hiddenChecks: featureDb.listHidden(feature.id).map((row) => {
                try {
                  return JSON.parse(row.contentJson) as unknown;
                } catch (error) {
                  self.warn("planning-stage.hidden_checks.parse_failed", error);
                  return row;
                }
              }),
            });
            self.writeFeaturePlanFile(feature.id, planDoc);
            return { planDoc, receipt, briefs };
          },
        );
        const settled = await Promise.allSettled(batchWork);
        const { fulfilled: batchResults, firstFailure } = collectSettled(settled);

        for (const item of batchResults) {
          featurePlans.push(item.planDoc);
          sealReceipts.push(item.receipt);
          for (const [taskId, brief] of item.briefs) {
            workerBriefsByTask.set(taskId, brief as WorkerBrief);
          }
        }
        if (firstFailure !== undefined) throw firstFailure;
      }
    }
  } catch (error) {
    self.planningAbort?.abort();
    const detail = error instanceof Error ? error.message : String(error);
    const isMissingCheck =
      error instanceof FeaturePlanError &&
      (error.code === "missing_visible_check" ||
        error.code === "uncovered_requirement" ||
        error.code === "missing_oracle");
    return {
      ok: false,
      status: "rejected",
      projectId,
      reason: isMissingCheck ? "traceability_gate_failed" : "feature_plan_rejected",
      message: detail,
      masterPlan,
      phase0Recipes,
      featureArchitectures: wave1ArchResult,
      traceability: null,
      compilation: null,
      errors: [detail],
    };
  }

  self.restoreFeatureEdges(preservedFeatureEdges);

  // Task author: runs once the feature plans are committed and before the graph compiles.
  await self.authorTaskDetails(featurePlans, masterPlan, {
    useModel: input.featureModel === undefined && self.defaultFeatureModel === undefined,
    parallelism: Math.max(1, Math.min(parallelism.providerSlots, parallelism.hardwareSlots)),
  });

  if (self.deadlineReached(deadlineAt)) {
    return self.deadlineFailure({
      projectId,
      masterPlan,
      phase0Recipes,
      featureArchitectures: wave1ArchResult,
      planningDeadlineMs,
      stage: "before the traceability gate; the plan is not yet proven traceable",
    });
  }

  const omittedChecks = new Set(input.omitChecksForRequirementIds ?? []);
  const compilationInput = self.buildCompilationInput({
    masterPlan,
    wave1Specs,
    featurePlans,
    sealReceipts,
    featureDb,
    requirementsInput: input.requirements,
    totalBudgetMicroUsd: toSafeMicroUsd(totalUnits),
    platform: input.platform ?? "windows",
    planEpoch,
    compiledAt,
    omittedChecks,
    requirementGroups: memberIdsByRequirementGroup,
    brownfieldNames: existingRepo?.names ?? [],
  });

  const traceabilityReport = new TraceabilitySqlGate().check(
    compilationInput,
    {
      unresolvedContradictions: (compInput) =>
        compInput.contradictions.filter((edge) => !edge.resolved),
    },
    {
      sealedCheckIds: (compInput, featureId) =>
        compInput.checks
          .filter((check) => check.featureId === featureId && check.visibility === "sealed")
          .map((c) => c.id),
    },
  );

  let repairedCompilation: CompilationInput | null = null;
  const compiler = new DeterministicGraphCompiler({
    planner: {
      repair: (current, diagnostics) => {
        const repaired = repairParallelWriteScopes(current, diagnostics);
        if (repaired) repairedCompilation = repaired;
        return repaired;
      },
    },
  });
  const compilation = compiler.compileFeatureWave(compilationInput);
  if (compilation.ok && repairedCompilation) {
    syncFeaturePlanWriteScopes(featurePlans, repairedCompilation);
  }

  const traceabilitySummary: TraceabilityVerificationSummary = {
    passed:
      traceabilityReport.diagnostics.length === 0 &&
      traceabilityReport.unverifiedRequirements.length === 0 &&
      traceabilityReport.unimplementedRequirements.length === 0 &&
      traceabilityReport.orphanTasks.length === 0,
    unverifiedRequirements: traceabilityReport.unverifiedRequirements,
    unimplementedRequirements: traceabilityReport.unimplementedRequirements,
    orphanTasks: traceabilityReport.orphanTasks,
    diagnostics: traceabilityReport.diagnostics.map((d) => ({ code: d.code, message: d.message })),
    sealedCheckCount: compilationInput.checks.filter((c) => c.visibility === "sealed").length,
    visibleCheckCount: compilationInput.checks.filter((c) => c.visibility === "visible").length,
  };

  if (!traceabilitySummary.passed || !compilation.ok) {
    const errorMessages = [
      ...traceabilityReport.diagnostics.map((d) => d.message),
      ...compilation.diagnostics.map((d) => d.message),
    ];
    return {
      ok: false,
      status: "rejected",
      projectId,
      reason: "traceability_gate_failed",
      message:
        errorMessages.join(" ") ||
        "TraceabilitySqlGate / DeterministicGraphCompiler rejected the plan.",
      masterPlan,
      phase0Recipes,
      featureArchitectures: wave1ArchResult,
      traceability: traceabilitySummary,
      compilation,
      errors: [...new Set(errorMessages)],
    };
  }

  const sliceGraphBase = self.readSliceGraphBase(planEpoch);
  const projectPrefix = {
    projectId,
    stackOverview: input.stackOverview ?? `${projectKind} web application`,
    universalRules: [...(input.universalRules ?? [])],
  };

  const compiledTasks: CompiledTaskSummary[] = [];
  const stampByTask = new Map(compilation.snapshot.tasks.map((stamp) => [stamp.taskId, stamp]));
  // Time-box: once the deadline is reached, stop expanding briefs. Tasks, checks and traceability
  // are already final at this point, so the emitted plan stays fully traceable; only documentation
  // depth degrades and the plan summary says so.
  let briefExpansionStopped = false;
  let fallbackBriefCount = 0;
  const allowBriefExpansion = (): boolean => {
    if (briefExpansionStopped) return false;
    if (self.deadlineReached(deadlineAt)) {
      briefExpansionStopped = true;
      return false;
    }
    return true;
  };

  for (const recipe of phase0Recipes) {
    const expandBrief = allowBriefExpansion();
    if (!expandBrief) fallbackBriefCount += 1;
    const sliceBrief = expandBrief
      ? self.compileBriefSafe(
          sliceGraphBase,
          projectPrefix,
          recipe.id,
          recipe.level,
          recipe.writeScope,
        )
      : null;
    if (isOversizeRefusal(sliceBrief)) {
      return {
        ok: false,
        status: "rejected",
        projectId,
        reason: "oversized_must_task",
        message: sliceBrief.summary,
        masterPlan,
        phase0Recipes,
        featureArchitectures: wave1ArchResult,
        traceability: traceabilitySummary,
        compilation,
        errors: [sliceBrief.summary],
      };
    }
    const sliceSha = sliceBrief ? sliceBrief.brief.manifest.sliceSha256 : sha256Hex(recipe.id);
    const briefText = sliceBrief ? sliceBrief.text : recipe.steps.join("\n");
    self.persistCompiledTaskBrief(recipe.id, {
      band: "phase0",
      step: recipe.id,
      level: recipe.level,
      writeScope: recipe.writeScope,
      briefText,
      sliceSha256: sliceSha,
      compiledAt,
      planEpoch,
      packet: sliceBrief?.brief.packet ?? null,
      durationMinutes: 15,
      juniorCostMicroUsd: 25_000,
      criticalPath: recipe.stage === "serial",
    });
    compiledTasks.push({
      taskId: recipe.id,
      featureId: masterPlan.walkingSkeletonFeatureId,
      title: recipe.title,
      band: "phase0",
      level: recipe.level,
      writeScope: recipe.writeScope,
      dependsOn: recipe.dependsOn,
      implementsRequirementIds: [],
      sliceSha256: sliceSha,
      briefText,
      workerBrief: null,
      compiledBrief: sliceBrief,
    });
  }

  for (const planDoc of featurePlans) {
    const waveIndex = waveIndexByFeature.get(planDoc.featureId) ?? 1;
    const allTasks = [...planDoc.tasks, planDoc.integration];
    for (const task of allTasks) {
      const expandBrief = allowBriefExpansion();
      if (!expandBrief) fallbackBriefCount += 1;
      const sliceBrief = expandBrief
        ? self.compileBriefSafe(sliceGraphBase, projectPrefix, task.id, task.level, task.writeScope)
        : null;
      if (isOversizeRefusal(sliceBrief)) {
        return {
          ok: false,
          status: "rejected",
          projectId,
          reason: "oversized_must_task",
          message: sliceBrief.summary,
          masterPlan,
          phase0Recipes,
          featureArchitectures: wave1ArchResult,
          traceability: traceabilitySummary,
          compilation,
          errors: [sliceBrief.summary],
        };
      }
      const stamp = stampByTask.get(task.id);
      const sliceSha =
        stamp?.compiledSliceSha256 ?? sliceBrief?.brief.manifest.sliceSha256 ?? sha256Hex(task.id);
      const briefText = sliceBrief?.text ?? task.goal;
      self.persistCompiledTaskBrief(task.id, {
        band: "wave1",
        waveIndex,
        step: null,
        level: task.level,
        writeScope: task.writeScope,
        briefText,
        sliceSha256: sliceSha,
        compiledAt,
        planEpoch,
        packet: sliceBrief?.brief.packet ?? null,
        durationMinutes: task.taskType === "feature_integration" ? 25 : 20,
        juniorCostMicroUsd: task.taskType === "feature_integration" ? 50_000 : 30_000,
        criticalPath: task.taskType === "feature_integration",
      });
      compiledTasks.push({
        taskId: task.id,
        featureId: planDoc.featureId,
        title: task.goal,
        band: "wave1",
        waveIndex,
        level: task.level,
        writeScope: task.writeScope,
        dependsOn: task.dependsOn,
        implementsRequirementIds: expandRequirementIds(
          task.requirementIds,
          memberIdsByRequirementGroup,
        ),
        sliceSha256: sliceSha,
        briefText,
        workerBrief: workerBriefsByTask.get(task.id) ?? null,
        compiledBrief: sliceBrief,
      });
    }
  }

  const crossWaveErrors = verifyCrossWaveConsistency({
    plannedWaves,
    plannedSpecs: wave1Specs,
    featurePlans,
    sealReceipts,
    compiledTasks,
    waveIndexByFeature,
  });
  if (crossWaveErrors.length > 0) {
    return {
      ok: false,
      status: "rejected",
      projectId,
      reason: "feature_plan_rejected",
      message: crossWaveErrors.join("; "),
      masterPlan,
      phase0Recipes,
      featureArchitectures: wave1ArchResult,
      traceability: traceabilitySummary,
      compilation,
      errors: crossWaveErrors,
    };
  }

  const planningElapsedMs = self.now() - createdAt;
  const deadlineExceeded = briefExpansionStopped || planningElapsedMs >= planningDeadlineMs;
  const mergedLeafCount = Math.max(0, leafSynthesis.sliceTaskCount - leafSynthesis.leafTaskCount);
  const leafWarnings: string[] = [];
  if (self.deterministicFallbackCount > 0) {
    leafWarnings.push(
      `${String(self.deterministicFallbackCount)} feature planner/oracle LLM call(s) fell back to deterministic synthesis.`,
    );
  }
  if (deadlineExceeded) {
    leafWarnings.push(
      `Planning deadline ${String(planningDeadlineMs)} ms exceeded after ${String(planningElapsedMs)} ms; ${String(fallbackBriefCount)} task brief(s) kept deterministic goal text. Traceability is unaffected.`,
    );
  }
  if (leafSynthesis.leafTaskCount > maxLeafTasksTotal) {
    leafWarnings.push(
      `Leaf ceiling ${String(maxLeafTasksTotal)} could not be enforced because every one of the ${String(wave1Specs.length)} feature(s) keeps at least one leaf; emitting ${String(leafSynthesis.leafTaskCount)} leaves.`,
    );
  }
  const leafPlan: LeafTaskPlanSummary = {
    maxLeafTasksTotal,
    maxLeafTasksPerFeature: perFeatureLeafBound,
    leafTaskCount: leafSynthesis.leafTaskCount,
    integrationTaskCount: featurePlans.length,
    requirementSpecCount: input.requirements.filter((requirement) =>
      wave1Ids.has(requirement.featureId),
    ).length,
    requirementGroupCount: memberIdsByRequirementGroup.size,
    mergedLeafCount,
    features: leafSynthesis.features,
    planningDeadlineMs,
    planningElapsedMs,
    deadlineExceeded,
    fallbackBriefCount,
    warnings: leafWarnings,
  };

  const dependencyGraph = self.buildDependencyGraph(masterPlan, compiledTasks);
  const planPreview = self.buildPlanPreview(
    masterPlan,
    compiledTasks,
    input.workItemId ?? "WI-PROJECT",
  );
  const exportedFiles = await self.exportPlanViews({
    masterPlan,
    compiledTasks,
    dependencyGraph,
    traceability: traceabilitySummary,
    planPreview,
    leafPlan,
    plansExportDir: input.plansExportDir ?? path.join(self.workspaceDir, ".ef-harness", "plans"),
  });

  return {
    ok: true,
    status: "accepted",
    projectId,
    masterPlan,
    phase0Recipes,
    featureArchitectures: wave1ArchResult,
    featurePlans,
    sealReceipts,
    compiledTasks,
    dependencyGraph,
    traceability: traceabilitySummary,
    compilation,
    exportedFiles,
    planPreview,
    leafPlan,
  };
}
