/** PlanningStage: the main planning run. */

import { saveWeakParts } from "./plan-walk.js";
import { repoProfile } from "@ef-harness/brownfield";
import { featureWorkLanded } from "../execution/project-setup.js";
import { RUNTIME_LIMITS } from "../config/runtime-limits.js";
import fs from "node:fs";
import path from "node:path";
import {
  addTaskTests,
  DeterministicGraphCompiler,
  FeaturePlanDatabase,
  FeaturePlanError,
  FeaturePlanningSession,
  RequirementGroupRegistry,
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
  ROUTER_MODULE,
  buildingBlocks,
  usesStarterRoutes,
  linkedJourneys,
  menuFile,
  navLines,
  navPlan,
  navScreens,
  sidesOf,
} from "@ef-harness/planner";
import { settlePlanMoves } from "./plan-moves.js";
import { deliveredSlice, withGoal, withoutDetail } from "./planning-master-plan.js";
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
  readScreensByFeature,
  cachedFeatureStillMatches,
  collectSettled,
  DEFAULT_ROSTER,
  defaultWaveTokenBudget,
  resolveLeafTaskBound,
  sha256Hex,
  toPlannerRequirementInput,
  toSafeMicroUsd,
  toTouchTags,
  upstreamFeaturesOf,
  verifyCrossWaveConsistency,
  inMinutes,
  letOthersRun,
  planningDeadlineFor,
} from "./planning-stage-support.js";
import { repairRequirementLinks } from "./planning-gate-repair.js";
import { FeaturePlanUnrecoverableError, PlanningProviderMissingError, spendingLimitWords, startAuthorTaskDetailsForStage } from "./planning-feature-model.js";
import { SavedProviderKeyUnavailableError } from "../connections/usage-and-keys.js";
import {
  createRequirementGroupIdAllocator,
  expandRequirementIds,
  isOversizeRefusal,
  synthesizeLeafTasks,
  toGroupedRequirement,
} from "./planning-leaf-tasks.js";
import { checkPlanCompleteness, featureProductView, findContradictions, type CompletenessFailure } from "@ef-harness/planner";
import { draftFiles } from "./draft-files.js";
import { featureInputsHash, reusableFeaturePlans } from "./feature-reuse.js";
import { exportThroughIndex } from "./feature-exports.js";
import { addRouteDependencies } from "./route-dependencies.js";
import {
  addRealDependencies,
  isolateSharedLeafScopes,
  reviewPromptFor,
  reviewRepairsOf,
  softRepairsOf,
  type SoftRepair,
  completenessInputFor,
  completenessOutcomeOf,
  completenessWarningText,
  frameworkFromStack,
  nextAppRouterFromStack,
  plannedTasksForContradictions,
  routesForContradictions,
  readArchitectGate,
  readCapabilities,
  readFeatureRoutes,
  splitCompleteness,
} from "./planning-plan-gate.js";
import { dedupeIntegrationTaskIds, repairLeafGroupTasks } from "./planning-plan-normalize.js";
import { recordPlannedTasks } from "./planning-task-records.js";
import {
  applyCapabilityCoverage,
  applyContractProducers,
  applyDeterministicG5Fixes,
  applyNonNextRouteCoverage,
  applyRouteAdapters,
} from "./planning-repair.js";

export async function run(
  self: PlanningStage,
  input: PlanningStageInput,
): Promise<PlanningStageResult> {
  const projectId = input.projectId ?? self.stateDb.projectId;
  const projectKind = input.projectKind ?? "web_saas";
  self.deterministicFallbackCount = 0;
  self.headOfRun = undefined;
  const createdAt = self.now();
  const compiledAt = new Date(createdAt).toISOString();
  const planEpoch = input.planEpoch ?? 1;
  const currency: CurrencyKind = input.currency ?? "usd";
  const totalUnits = input.totalBudgetUnits ?? 20_000_000n;
  const waveTokenBudget =
    input.waveTokenBudget ?? defaultWaveTokenBudget(input.requirements.length);
  const parallelism = input.parallelism ?? { ...RUNTIME_LIMITS.planningParallelism };
  const maxLeafTasksTotal = resolveLeafTaskBound(input.maxLeafTasksTotal, self.maxLeafTasksTotal);
  // BUG-017: without an explicit deadline the run gets max(30 min, tasks × 45 s); the requirement count stands in for the tasks.
  const planningDeadlineMs =
    input.planningDeadlineMs ??
    (self.planningDeadlineExplicit ? self.planningDeadlineMs : planningDeadlineFor(input.requirements.length));
  let deadlineAt = createdAt + planningDeadlineMs;
  // A limit nobody set counts from the last finished piece of work, so a big app that keeps moving is never cut off.
  const fixedLimit = input.planningDeadlineMs !== undefined || self.planningDeadlineExplicit;
  const pieceFinished = (): void => {
    if (!fixedLimit) deadlineAt = Math.max(deadlineAt, self.now() + planningDeadlineMs);
  };
  // One controller per run. cancel() aborts the run that is current; this run passes `signal` down explicitly, so a later run
  // (a stall retry) never changes what an earlier, abandoned run reads.
  const abort = new AbortController();
  self.planningAbort = abort;
  const signal = abort.signal;
  self.featureFallbackIds.clear();
  self.gateRepairNotes = input.gateRepairNotes ?? {};
  self.requireLeafRequirements = input.requireLeafRequirements === true;
  const cancelled = (): PlanningStageResult => ({
    ok: false,
    status: "rejected",
    projectId,
    reason: "cancelled",
    message: "Planning was stopped before it finished. What is planned so far is kept: Retry goes on from there.",
    masterPlan: null,
    phase0Recipes: [],
    featureArchitectures: null,
    traceability: null,
    compilation: null,
    errors: ["cancelled"],
  });

  const recipeGenerator = new Phase0RecipeGenerator();
  const existingRepo = input.existingRepo;
  self.featureOrder = input.features.filter((feature) => feature.active !== false).map((feature) => feature.id);
  const phase0Plan = recipeGenerator.generate({
    projectKind,
    ...(existingRepo ? { brownfield: true } : {}),
    database: input.architecture?.database ?? true,
    auth: input.architecture?.auth ?? false,
    ...input.access,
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
      ...input.access,
      ...(input.architecture?.stack ? { stack: [...input.architecture.stack] } : {}),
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

  if (signal.aborted) return cancelled();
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
  const model = self.resolveFeatureModel(
    input.featureModel,
    {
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
    },
    signal,
  );
  // Group ids are planner-internal: they never replace a requirement spec, they only let one leaf
  // task implement several specs. The member map restores per-requirement traceability below.
  const memberIdsByRequirementGroup = new Map<string, readonly string[]>();
  const groupRegistry = new RequirementGroupRegistry();
  const architectureFacts = self.readArchitectureFacts();
  // Until a feature has landed, the build itself puts a changed plan's tables in place (`renewPlannedTables`).
  const databaseExists =
    self.stateDb.getMeta("phase0_gate0_status") === "gate0_pass" &&
    (repoProfile.isExistingRepo(repoProfile.readRepoProfile(self.stateDb)) || (await featureWorkLanded(self.workspaceDir)));
  const screensByFeature = readScreensByFeature(self.stateDb);
  // The shared pieces of the starter, said to every planner and writer of code. An app that has features already gets
  // the router lines only when it has the router.
  const existing = repoProfile.isExistingRepo(repoProfile.readRepoProfile(self.stateDb));
  const starterRoutes =
    !existing &&
    usesStarterRoutes(projectKind, architectureFacts.stack.map((item) => item.name).join(", ")) &&
    (!databaseExists || fs.existsSync(path.join(self.workspaceDir, ROUTER_MODULE)));
  const sides = existing ? null : sidesOf(projectKind, architectureFacts.stack.map((item) => item.name).join(", "));
  const pageNav = sides === null ? null : navPlan(navScreens([...screensByFeature.values()].flat()), input.contracts ?? []);
  const blocks = [
    // A router from before the save limit does not have it.
    ...buildingBlocks({ database: !existing && (input.entities?.length ?? 0) > 0, routes: starterRoutes, sides, passwords: !existing && (!databaseExists || fs.existsSync(path.join(self.workspaceDir, "src/db/password.ts"))) && (input.entities ?? []).some((entity) => entity.columns?.some((column) => column.name === "password_hash")), saveLimit: !databaseExists || (starterRoutes && fs.readFileSync(path.join(self.workspaceDir, ROUTER_MODULE), "utf8").includes("tooManySaves")) }),
    ...(pageNav === null || sides === null ? [] : navLines(pageNav, menuFile(sides))),
  ];
  const factsWithBlocks = { ...architectureFacts, conventions: [...architectureFacts.conventions, ...blocks] };
  const productViewOf = (requirements: readonly { readonly id: string }[]) =>
    featureProductView(input.product!.plan, new Set(requirements.map((requirement) => requirement.id)), input.product!.ownerBrief);
  const featureInputs = new Map(
    wave1Specs.map((feature) => {
      const leaves = leafSynthesis.leavesByFeature.get(feature.id) ?? [];
      const own = (items: readonly { readonly featureId: string }[] | undefined): unknown[] => (items ?? []).filter((item) => item.featureId === feature.id);
      const hash = featureInputsHash({
        feature,
        requirements: leaves.map((leaf) => leaf.requirements),
        contracts: own(input.contracts),
        entities: own(input.entities),
        stack: architectureFacts.stack,
        screens: screensByFeature.get(feature.id) ?? [],
        ...(input.product ? { product: productViewOf(leaves.flatMap((leaf) => leaf.requirements)) } : {}),
      });
      return [feature.id, { hash, groups: leaves.length }] as const;
    }),
  );
  const reusable = reusableFeaturePlans(input.cachedPlanning?.completedFeatures ?? {}, featureInputs);
  const allocateRequirementGroupId = createRequirementGroupIdAllocator(
    new Set([
      ...reusable.groupIds,
      ...input.features.map((feature) => feature.id),
      ...input.requirements.map((requirement) => requirement.id),
    ]),
  );

  const featureSpecById = new Map(wave1Specs.map((spec) => [spec.id, spec]));
  // The planning order of the features, so each feature line reads "feature 3 of 12".
  const plannedFeatureIds = plannedWaves
    .flatMap((wave) => wave.featureIds)
    .filter((id, index, all) => all.indexOf(id) === index && featureSpecById.has(id));
  const featureNumberById = new Map(plannedFeatureIds.map((id, index) => [id, index + 1] as const));
  /** Features the model could not plan, collected across every wave: the stage fails after the last one, naming them all. */
  const unrecoverableFailures: FeaturePlanUnrecoverableError[] = [];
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
          const savedGroupIds = reusable.features[feature.id]?.groupIds;
          const reqs = featureLeaves.map((leaf, index) => {
            const groupId = savedGroupIds?.length === featureLeaves.length ? savedGroupIds[index]! : allocateRequirementGroupId();
            memberIdsByRequirementGroup.set(
              groupId,
              leaf.requirements.map((requirement) => requirement.id),
            );
            return toPlannerRequirementInput(
              toGroupedRequirement(feature, groupId, index + 1, featureLeaves.length, leaf, groupRegistry),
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
            facts: factsWithBlocks,
            upstream: upstreamFeaturesOf(feature, ownershipMap),
            exportsByFeature,
            databaseExists,
            screens: screensByFeature.get(feature.id) ?? [],
          });
          const withProduct = input.product
            ? { ...architectureContext, product: productViewOf(featureLeaves.flatMap((leaf) => leaf.requirements)) }
            : architectureContext;
          const saved = { inputsHash: featureInputs.get(feature.id)?.hash ?? "", groupIds: reqs.map((requirement) => requirement.id) };
          return { feature, reqs, contracts, entities, architectureContext: withProduct, saved };
        });

        const batchWork = batchPayloads.map(
          async ({ feature, reqs, contracts, entities, architectureContext, saved }) => {
            const cached = reusable.features[feature.id];
            if (cached && cachedFeatureStillMatches(cached)) {
              self.rehydrateHiddenChecks(featureDb, feature.id, cached.hiddenChecks);
              self.onLog?.("info", "planning.feature.resumed_from_checkpoint", {
                featureId: feature.id,
              });
              self.writeFeaturePlanFile(feature.id, cached.featurePlan);
              exportsByFeature.set(feature.id, exportedNames(cached.featurePlan));
              if (cached.carried) {
                // From here on it is this run's own plan.
                reusable.features[feature.id] = { ...cached, carried: false };
                input.onFeatureCompleted?.(feature.id, reusable.features[feature.id]!);
              }
              return {
                planDoc: cached.featurePlan,
                receipt: cached.sealReceipt,
                briefs: cached.workerBriefs,
              };
            }
            const position = featureNumberById.get(feature.id) ?? 0;
            self.onPipelineActivity?.({ stage: "planning", kind: "feature", status: "started", index: position, total: plannedFeatureIds.length, text: `Planning feature ${String(position)} of ${String(plannedFeatureIds.length)}: ${feature.title}` });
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
              requirementGroups: groupRegistry.records(feature.id),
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
            exportsByFeature.set(feature.id, exportedNames(planDoc));
            const briefs = [...planDoc.tasks, planDoc.integration].map(
              (task) => [task.id, session.authorizeWorker(task.id)] as const,
            );
            // A cancelled run checkpoints nothing: its late result is dropped.
            if (signal.aborted) throw new Error("Planning was cancelled.");
            // A stand-in plan (offline and test runs only) is never checkpointed, so Retry plans this feature again.
            if (!self.featureFallbackIds.has(feature.id)) {
              input.onFeatureCompleted?.(feature.id, {
                completedAt: self.now(),
                ...saved,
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
            }
            self.writeFeaturePlanFile(feature.id, planDoc);
            pieceFinished();
            const doneAt = featureNumberById.get(feature.id) ?? 0;
            self.onPipelineActivity?.({ stage: "planning", kind: "feature", status: "done", index: doneAt, total: plannedFeatureIds.length, text: `Planned feature ${String(doneAt)} of ${String(plannedFeatureIds.length)}: ${feature.title}` });
            return { planDoc, receipt, briefs };
          },
        );
        const settled = await Promise.allSettled(batchWork);
        // A feature the model could not plan does not stop its siblings: they finish and checkpoint, and the stage fails
        // after the last wave, naming every failed feature. Any other failure (network, credential, cancel) stops the run.
        const isUnrecoverable = (item: PromiseSettledResult<unknown>): boolean =>
          item.status === "rejected" && item.reason instanceof FeaturePlanUnrecoverableError;
        for (const item of settled) {
          if (item.status === "rejected" && item.reason instanceof FeaturePlanUnrecoverableError) unrecoverableFailures.push(item.reason);
        }
        const { fulfilled: batchResults, firstFailure } = collectSettled(settled.filter((item) => !isUnrecoverable(item)));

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
    const wasCancelled = signal.aborted;
    abort.abort();
    if (wasCancelled) return cancelled();
    if (error instanceof SavedProviderKeyUnavailableError || error instanceof PlanningProviderMissingError) {
      const cause = error instanceof SavedProviderKeyUnavailableError ? error.message : "No model provider key is saved for planning";
      return {
        ok: false,
        status: "rejected",
        projectId,
        reason: "provider_key_unavailable",
        message: `${cause}. Add or repair your provider key under System, Connections, then press Retry.`,
        masterPlan,
        phase0Recipes,
        featureArchitectures: wave1ArchResult,
        traceability: null,
        compilation: null,
        errors: [cause],
      };
    }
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

  if (unrecoverableFailures.length > 0) {
    // Every feature that failed is named, so the owner sees the whole list in one message; the planned ones are already saved.
    const titleOf = (featureId: string): string => featureSpecById.get(featureId)?.title ?? featureId;
    const failedIds = [...new Set(unrecoverableFailures.map((failure) => failure.featureId))];
    const names = failedIds.map(titleOf);
    const details = unrecoverableFailures.map((failure) => failure.message);
    // The model did nothing wrong when the money ran out: say that, not "could not plan".
    const spent = details.map(spendingLimitWords).find((text) => text !== undefined);
    return {
      ok: false,
      status: "rejected",
      projectId,
      reason: spent !== undefined ? "spending_cap_reached" : "feature_plans_failed",
      message: spent !== undefined ? keptAfterSpending(spent) : `Could not plan: ${names.join(", ")} — press Retry`,
      masterPlan,
      phase0Recipes,
      featureArchitectures: wave1ArchResult,
      traceability: null,
      compilation: null,
      errors: details,
    };
  }

  if (signal.aborted) return cancelled();
  // Ids changed below, so the old record of each can be dropped.
  const renamedTasks: { from: string; to: string }[] = [];
  {
    // Feature plans are written without knowing the other feature plans. Keep their integration task ids unique
    // before the graph compiles; a colliding id is reported later as duplicate_task_id and is not a completeness gap.
    const normalized = dedupeIntegrationTaskIds(featurePlans);
    if (normalized.renames.length > 0) {
      featurePlans.splice(0, featurePlans.length, ...normalized.plans);
      for (const rename of normalized.renames) {
        const plan = featurePlans.find((item) => item.featureId === rename.featureId);
        if (plan !== undefined) {
          self.writeFeaturePlanFile(plan.featureId, plan);
          const cached = reusable.features[plan.featureId];
          const brief =
            cached?.workerBriefs.find(([taskId]) => taskId === rename.from)?.[1] ??
            workerBriefsByTask.get(rename.from);
          if (brief !== undefined) workerBriefsByTask.set(rename.to, brief as WorkerBrief);
          if (cached !== undefined && !self.featureFallbackIds.has(plan.featureId)) {
            input.onFeatureCompleted?.(plan.featureId, {
              ...cached,
              featurePlan: plan,
              workerBriefs: cached.workerBriefs.map(([taskId, wb]) =>
                taskId === rename.from ? ([rename.to, wb] as const) : ([taskId, wb] as const),
              ),
            });
          }
        }
      }
      renamedTasks.push(...normalized.renames);
      self.onLog?.("warn", "planning.integration_ids.deduped", { renames: normalized.renames });
    }
  }
  // Pre-gate deterministic normalization: close mechanical G1/G2/G3/G4/G5/G6 gaps at $0 cost BEFORE
  // compilation, completeness checking, and task authoring. This prevents repair-loop churn and keeps
  // task detail_hash stable across resumes (zero ping-pong re-authoring).
  const stackFramework = frameworkFromStack(architectureFacts.stack.map((item) => item.name));
  const activeContracts = (input.contracts ?? []).filter((contract) => wave1Ids.has(contract.featureId));
  const activeRoutes = readFeatureRoutes(self.stateDb).filter((route) => wave1Ids.has(route.featureId));
  const activeCapabilities = readCapabilities(self.stateDb, new Set(featurePlans.map((plan) => plan.featureId)));
  const canRepairLeafGroups =
    self.modelGateway !== undefined ||
    input.featureModel !== undefined ||
    self.defaultFeatureModel !== undefined ||
    self.allowDeterministicFallback;
  const planFingerprintBefore = new Map(featurePlans.map((plan) => [plan.featureId, JSON.stringify(plan)] as const));
  {
    if (canRepairLeafGroups) {
      const leafRepaired = repairLeafGroupTasks(featurePlans);
      // The plans can change with no rename: a group id in a behavior or a check is taken out in place.
      featurePlans.splice(0, featurePlans.length, ...leafRepaired.plans);
      if (leafRepaired.renames.length > 0) {
        renamedTasks.push(...leafRepaired.renames);
        for (const rename of leafRepaired.renames) {
          const brief = workerBriefsByTask.get(rename.from);
          if (brief !== undefined) workerBriefsByTask.set(rename.to, brief);
        }
        self.onLog?.("info", "planning.leaf_groups.repaired", { count: leafRepaired.renames.length });
      }
    }

    const routed = applyRouteAdapters(featurePlans, activeRoutes, stackFramework);
    if (routed.added.length > 0) {
      featurePlans.splice(0, featurePlans.length, ...routed.plans);
      self.onLog?.("info", "planning.route_adapters.added", { count: routed.added.length });
    }

    const nonNextRouted = applyNonNextRouteCoverage(featurePlans, activeRoutes, stackFramework);
    if (nonNextRouted.bound.length > 0) {
      featurePlans.splice(0, featurePlans.length, ...nonNextRouted.plans);
      self.onLog?.("info", "planning.non_next_routes.bound", { count: nonNextRouted.bound.length });
    }

    const produced = applyContractProducers(featurePlans, activeContracts);
    if (produced.added.length > 0) {
      featurePlans.splice(0, featurePlans.length, ...produced.plans);
      self.onLog?.("info", "planning.contract_producers.added", { count: produced.added.length });
    } else {
      featurePlans.splice(0, featurePlans.length, ...produced.plans);
    }

    const g5Fixed = applyDeterministicG5Fixes(featurePlans);
    if (g5Fixed.fixedCount > 0) {
      featurePlans.splice(0, featurePlans.length, ...g5Fixed.plans);
      self.onLog?.("info", "planning.g5_checks.normalized", { count: g5Fixed.fixedCount });
    }

    const capCovered = applyCapabilityCoverage(featurePlans, activeCapabilities);
    if (capCovered.added.length > 0) {
      featurePlans.splice(0, featurePlans.length, ...capCovered.plans);
      self.onLog?.("info", "planning.capabilities.covered", { count: capCovered.added.length });
    }

    // A task that links no requirement would fail the traceability gate. Link it to what it already serves.
    const linked = repairRequirementLinks(featurePlans);
    if (linked.repaired.length > 0) {
      self.onPipelineActivity?.({ stage: "planning", kind: "check", status: "done", text: `Fixing ${String(linked.repaired.length)} tasks that had no requirement` });
      featurePlans.splice(0, featurePlans.length, ...linked.plans);
      self.onLog?.("warn", "planning.requirement_links.repaired", {
        tasks: linked.repaired.map((item) => ({ featureId: item.featureId, taskId: item.taskId, requirementIds: item.requirementIds })),
      });
    }

    // WP9: a consumed export becomes a real dependency on the task that owns it. Run BEFORE gates and BEFORE
    // task authoring so dependency edges are canonical on pass 1 and detail_hash never ping-pongs on resume.
    const dependencies = addRealDependencies(featurePlans);
    featurePlans.splice(0, featurePlans.length, ...dependencies.plans);
    const exported = exportThroughIndex(featurePlans);
    featurePlans.splice(0, featurePlans.length, ...exported.plans);
    if (exported.findings.length > 0) self.onLog?.("warn", "planning.index_exports.added", { items: exported.findings.slice(0, 50) });
    const frozenContractIds =
      featurePlans.length >= 2 ? new Set((input.contracts ?? []).map((c) => c.id)) : undefined;
    const onRoutes = addRouteDependencies(
      featurePlans,
      input.contracts ?? [],
      [...screensByFeature.values()].flat(),
      frozenContractIds ? { frozenContractIds } : undefined,
    );
    featurePlans.splice(0, featurePlans.length, ...onRoutes.plans);
    const isolated = isolateSharedLeafScopes(featurePlans);
    featurePlans.splice(0, featurePlans.length, ...isolated.plans);
    if (isolated.stripped.length > 0 || isolated.dropped.length > 0) {
      self.onLog?.("info", "planning.shared_leaf_scopes.isolated", {
        count: isolated.stripped.length,
        items: isolated.stripped.slice(0, 20),
        ...(isolated.dropped.length > 0 ? { dropped: isolated.dropped } : {}),
      });
    }
    // Where a page is reached by a link, a journey uses the link instead of typing the address.
    if (pageNav !== null) {
      const journeys = linkedJourneys(featurePlans.map((plan) => plan.journey), pageNav);
      featurePlans.splice(0, featurePlans.length, ...featurePlans.map((plan, index) => (journeys[index] === undefined ? plan : { ...plan, journey: journeys[index] })));
    }
    if (onRoutes.added.length > 0) self.onLog?.("info", "planning.route_dependencies.added", { count: onRoutes.added.length });
    if (dependencies.added.length > 0) self.onLog?.("info", "planning.real_dependencies.added", { count: dependencies.added.length });
    if (dependencies.cycles.length > 0) {
      self.onLog?.("warn", "planning.real_dependencies.cycle_skipped", { edges: dependencies.cycles.slice(0, 50) });
    }
    if (dependencies.unowned.length > 0) {
      self.onPipelineActivity?.({ stage: "planning", kind: "check", status: "done", text: completenessWarningText("G4", dependencies.unowned.length) });
      self.onLog?.("warn", "planning.real_dependencies.unowned", { items: dependencies.unowned.slice(0, 50) });
    }

    // A move made twice has one answer, the contract's, whatever a task said of it.
    const moved = settlePlanMoves(self.stateDb, featurePlans, input.contracts ?? []);
    featurePlans.splice(0, featurePlans.length, ...moved.plans);
    if (moved.changed.length > 0) self.onLog?.("info", "planning.repeated_moves.settled", { tasks: moved.changed });

    // Every task that writes logic gets its own test file, before the plans are saved, recorded and described.
    // An existing repository keeps its own way of testing.
    if (!repoProfile.isExistingRepo(repoProfile.readRepoProfile(self.stateDb))) {
      const tested = addTaskTests(featurePlans);
      featurePlans.splice(0, featurePlans.length, ...tested.plans);
    }

    // Persist any normalized feature plan back to its file & checkpoint so resumes load the canonical graph.
    for (const plan of featurePlans) {
      if (planFingerprintBefore.get(plan.featureId) === JSON.stringify(plan)) continue;
      self.writeFeaturePlanFile(plan.featureId, plan);
      const cached = reusable.features[plan.featureId];
      if (cached !== undefined && !self.featureFallbackIds.has(plan.featureId)) {
        const liveIds = new Set([...plan.tasks, plan.integration].map((task) => task.id));
        input.onFeatureCompleted?.(plan.featureId, {
          ...cached,
          featurePlan: plan,
          workerBriefs: cached.workerBriefs.filter(([taskId]) => liveIds.has(taskId)),
        });
      }
    }
  }
  self.restoreFeatureEdges(preservedFeatureEdges);
  // Before the slice graph is read: a task the repairs added needs its record to get a brief and to be built.
  const records = recordPlannedTasks(self.stateDb, featureDb, featurePlans, renamedTasks);
  if (records.added.length + records.dependencies + records.replaced.length > 0) {
    self.onLog?.("info", "planning.task_records.synced", { added: records.added, dependencies: records.dependencies, replaced: records.replaced });
  }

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

  self.onPipelineActivity?.({ stage: "planning", kind: "check", status: "started", text: "Checking the plan: every requirement has a task" });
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
    self.onPipelineActivity?.({ stage: "planning", kind: "check", status: "done", text: "Fixing shared write scopes between tasks" });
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

  // WP8: every page, endpoint, contract and task the plan names must be carried by a task. G1/G2/G3 and feature-owned G6 stop; G4/G5/G7/G8 and phase0 gaps warn.
  const completenessSplit = splitCompleteness(
    checkPlanCompleteness(
      completenessInputFor({
        plans: featurePlans,
        contracts: activeContracts.map((contract) => ({ id: contract.id, featureId: contract.featureId })),
        routes: activeRoutes,
        framework: stackFramework,
        capabilities: activeCapabilities,
        ...readArchitectGate(self.stateDb),
      }),
    ),
    self.featureFallbackIds,
  );
  const warningCounts = new Map<CompletenessFailure["rule"], number>();
  // G5 unknown entry points repair on the normal rounds; on the final attempt they are warnings like any other G5 finding.
  // A caller without repair rounds (a direct run) gets the final-attempt behaviour: the orchestrator passes false on its first run.
  const softFinal = input.finalGateRepair !== false;
  const softFailing = softFinal ? [] : completenessSplit.soft;
  const warningsNow = [...completenessSplit.warnings, ...(softFinal ? completenessSplit.soft : [])];
  for (const warning of warningsNow) warningCounts.set(warning.rule, (warningCounts.get(warning.rule) ?? 0) + 1);
  for (const [rule, count] of warningCounts) {
    self.onPipelineActivity?.({ stage: "planning", kind: "check", status: "done", text: completenessWarningText(rule, count) });
  }
  if (warningsNow.length > 0) {
    self.onLog?.("warn", "planning.plan_completeness.warnings", {
      warnings: warningsNow.slice(0, 50).map((warning) => ({ rule: warning.rule, featureId: warning.featureId, message: warning.message })),
    });
  }
  const completenessOutcome =
    completenessSplit.blocking.length + softFailing.length > 0
      ? completenessOutcomeOf(completenessSplit.blocking, softRepairsOf(softFailing), softFailing)
      : null;

  // WP13: tasks that contradict the architecture (routes outside the contracts, duplicate owners, Next.js layout). Warnings only.
  const contradictionTasks = plannedTasksForContradictions(featurePlans);
  const contradictions = findContradictions(contradictionTasks.tasks, {
    ...routesForContradictions(input.contracts ?? [], readFeatureRoutes(self.stateDb)),
    nextAppRouter: nextAppRouterFromStack(architectureFacts.stack.map((item) => item.name)),
    featureOfTask: contradictionTasks.featureOf,
  });
  if (contradictions.length > 0) {
    self.onPipelineActivity?.({
      stage: "planning",
      kind: "check",
      status: "done",
      text: `${String(contradictions.length)} ${contradictions.length === 1 ? "task disagrees" : "tasks disagree"} with the architecture`,
    });
    self.onLog?.("warn", "planning.contradictions", { issues: contradictions.slice(0, 50) });
  }

  // WP17: a second model reads the plan against the ten checks, only when the plan is otherwise clean. Off by default: zero calls.
  let reviewRepairs: SoftRepair[] = [];
  if (self.secondModelReview && traceabilitySummary.passed && compilation.ok && completenessOutcome === null) {
    const blockers = await self.runSecondModelReview(
      reviewPromptFor({
        plans: featurePlans,
        brief: input.stackOverview ?? "",
        requirementTitles: input.requirements.map((requirement) => requirement.title),
      }),
    );
    const mapped = reviewRepairsOf(blockers, featurePlans);
    // A feature's blocker is a repair on the normal rounds. On the final attempt every review finding is a note for the owner.
    reviewRepairs = softFinal ? [] : mapped.repairs;
    const notes = [
      ...(softFinal ? mapped.repairs.map((repair) => repair.message) : []),
      ...mapped.leftovers.map((blocker) => `${blocker.check}: ${blocker.problem}`),
    ];
    for (const note of notes.slice(0, 5)) {
      self.onPipelineActivity?.({ stage: "planning", kind: "check", status: "done", text: `Plan review note: ${note}` });
    }
    if (notes.length > 0) self.onLog?.("warn", "planning.second_model_review.notes", { notes: notes.slice(0, 20) });
  }
  const finalOutcome = completenessOutcome ?? (reviewRepairs.length > 0 ? completenessOutcomeOf([], reviewRepairs) : null);

  const checksPassed = traceabilitySummary.passed && compilation.ok && finalOutcome === null;
  self.onPipelineActivity?.({
    stage: "planning",
    kind: "check",
    status: checksPassed ? "done" : "failed",
    text: checksPassed ? "The plan checks passed" : "The plan checks found problems to fix",
  });
  if (!traceabilitySummary.passed || !compilation.ok || finalOutcome !== null) {
    const errorMessages = [
      ...traceabilityReport.diagnostics.map((d) => d.message),
      ...compilation.diagnostics.map((d) => d.message),
      ...(finalOutcome ? [...finalOutcome.blocking, ...softFailing].map((failure) => failure.message) : []),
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
      ...(finalOutcome !== null ? { completeness: finalOutcome } : {}),
    };
  }

  // Everything that can refuse the plan without reading a task's text is asked first, so a refused plan costs no text.
  const sliceRefusal = (reason: "oversized_must_task" | "feature_plan_rejected" | "spending_cap_reached", errors: readonly string[]): PlanningStageResult => ({
    ok: false,
    status: "rejected",
    projectId,
    reason,
    message: errors.join("; "),
    masterPlan,
    phase0Recipes,
    featureArchitectures: wave1ArchResult,
    traceability: traceabilitySummary,
    compilation,
    errors: [...errors],
  });
  const projectPrefix = {
    projectId,
    stackOverview: input.stackOverview ?? `${projectKind} web application`,
    universalRules: [...(input.universalRules ?? []), ...blocks],
  };
  const crossWaveErrors = verifyCrossWaveConsistency({
    plannedWaves,
    plannedSpecs: wave1Specs,
    featurePlans,
    sealReceipts,
    compiledTasks: [
      ...featurePlans.flatMap((plan) => [...plan.tasks, plan.integration].map((task) => ({ taskId: task.id, featureId: plan.featureId, band: "wave1", writeScope: task.writeScope }) as CompiledTaskSummary)),
    ],
    waveIndexByFeature,
  });
  if (crossWaveErrors.length > 0) return sliceRefusal("feature_plan_rejected", crossWaveErrors);
  const planFacts = self.readSliceGraphBase(planEpoch);
  // An earlier run's text is not part of this plan.
  const factsOnly = (taskId: string, goal: string): ReturnType<typeof withGoal> => withoutDetail(withGoal(planFacts, taskId, goal), taskId);
  const sized = [
    ...phase0Recipes.map((recipe) => ({ id: recipe.id, base: () => factsOnly(recipe.id, recipe.title), level: recipe.level, writeScope: recipe.writeScope })),
    ...featurePlans.flatMap((plan) =>
      [...plan.tasks, plan.integration].map((task) => ({ id: task.id, base: () => deliveredSlice(factsOnly(task.id, task.goal), task.id, task.delivers), level: task.level, writeScope: task.writeScope })),
    ),
  ];
  for (const item of sized) {
    await letOthersRun();
    const brief = await self.compileBriefSafe(item.base(), projectPrefix, item.id, item.level, item.writeScope);
    if (isOversizeRefusal(brief)) return sliceRefusal("oversized_must_task", [`The task "${item.id}" is too big for one step: its facts take ${String(brief.mustTokens)} tokens and ${String(brief.ceiling)} fit. Ask for that part in smaller pieces, or leave some of it for later, then Retry.`]);
  }
  if (signal.aborted) return cancelled();
  if (input.checkOnly === true) {
    return { ...sliceRefusal("feature_plan_rejected", []), reason: "checks_passed", message: "The checks of this plan pass." } as PlanningStageResult;
  }

  // Task author: runs ONLY AFTER the traceability, compiler, and completeness gates pass on the canonical
  // normalized graph. Rejected or repair-pass runs spend zero task-author tokens.
  if (input.skipTaskAuthor !== true) {
    if (signal.aborted) return cancelled();
    let spent: string | undefined;
    await startAuthorTaskDetailsForStage(self, async (connected) => {
      spent = await self.authorTaskDetails(featurePlans, masterPlan, {
        useModel: connected && input.featureModel === undefined && self.defaultFeatureModel === undefined,
        parallelism: Math.max(1, Math.min(parallelism.providerSlots, parallelism.hardwareSlots)),
        signal,
      });
    });
    if (spent !== undefined) return { ...sliceRefusal("spending_cap_reached", [spent]), message: keptAfterSpending(spent) } as PlanningStageResult;
    pieceFinished();
  }

  const sliceGraphBase = self.readSliceGraphBase(planEpoch);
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

  /** A written text too long for its brief is left out of it; the plan itself passed the size check above. */
  const briefOf = async (base: ReturnType<typeof withGoal>, taskId: string, level: CompiledTaskSummary["level"], writeScope: readonly string[]): Promise<Exclude<Awaited<ReturnType<PlanningStage["compileBriefSafe"]>>, { code: string }>> => {
    let brief = await self.compileBriefSafe(base, projectPrefix, taskId, level, writeScope);
    if (isOversizeRefusal(brief)) {
      self.onLog?.("warn", "planning.brief.without_text", { taskId, why: brief.summary });
      brief = await self.compileBriefSafe(withoutDetail(base, taskId), projectPrefix, taskId, level, writeScope);
    }
    return isOversizeRefusal(brief) ? null : brief;
  };

  for (const recipe of phase0Recipes) {
    await letOthersRun();
    const expandBrief = allowBriefExpansion();
    if (!expandBrief) fallbackBriefCount += 1;
    const sliceBrief = expandBrief
      ? await briefOf(withGoal(sliceGraphBase, recipe.id, recipe.title), recipe.id, recipe.level, recipe.writeScope)
      : null;
    if (signal.aborted) return cancelled();
    const sliceSha = sliceBrief ? sliceBrief.brief.manifest.sliceSha256 : sha256Hex(recipe.id);
    const briefText = sliceBrief ? sliceBrief.text : recipe.steps.join("\n");
    self.persistCompiledTaskBrief(recipe.id, {
      band: "phase0",
      step: recipe.id,
      goal: recipe.title,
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
      await letOthersRun();
      if (signal.aborted) return cancelled();
      const expandBrief = allowBriefExpansion();
      if (!expandBrief) fallbackBriefCount += 1;
      const sliceBrief = expandBrief
        ? await briefOf(deliveredSlice(withGoal(sliceGraphBase, task.id, task.goal), task.id, task.delivers), task.id, task.level, task.writeScope)
        : null;
      const stamp = stampByTask.get(task.id);
      const sliceSha =
        stamp?.compiledSliceSha256 ?? sliceBrief?.brief.manifest.sliceSha256 ?? sha256Hex(task.id);
      const briefText = sliceBrief?.text ?? task.goal;
      self.persistCompiledTaskBrief(task.id, {
        band: "wave1",
        waveIndex,
        step: null,
        goal: task.goal,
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

  const planningElapsedMs = self.now() - createdAt;
  const deadlineExceeded = briefExpansionStopped || self.deadlineReached(deadlineAt);
  const mergedLeafCount = Math.max(0, leafSynthesis.sliceTaskCount - leafSynthesis.leafTaskCount);
  const leafWarnings: string[] = [];
  if (self.deterministicFallbackCount > 0) {
    leafWarnings.push(
      `${String(self.deterministicFallbackCount)} feature planner/oracle LLM call(s) fell back to deterministic synthesis.`,
    );
  }
  if (deadlineExceeded) {
    leafWarnings.push(
      `Planning took longer than its limit of ${inMinutes(planningDeadlineMs)}, so ${String(fallbackBriefCount)} task(s) carry only their goal and not their steps.`,
    );
  }
  if (leafSynthesis.leafTaskCount > maxLeafTasksTotal) {
    leafWarnings.push(
      `Leaf ceiling ${String(maxLeafTasksTotal)} could not be enforced because every one of the ${String(wave1Specs.length)} feature(s) keeps at least one leaf; emitting ${String(leafSynthesis.leafTaskCount)} leaves.`,
    );
  }
  saveWeakParts(self.stateDb, { standardFeatures: self.featureFallbackIds.size });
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
  if (signal.aborted) return cancelled();
  const exportedFiles = await self.exportPlanViews({
    masterPlan,
    compiledTasks,
    dependencyGraph,
    traceability: traceabilitySummary,
    planPreview,
    leafPlan,
    plansExportDir: input.plansExportDir ?? path.join(self.workspaceDir, ".ef-harness", "plans"),
  });
  // The final plan pack now holds everything the drafts showed, so they go.
  draftFiles(self.workspaceDir).clear();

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

/** The names a feature's tasks make public, for the features planned after it. */
const keptAfterSpending = (words: string): string => `${words} Then press Retry: what is already planned is kept.`;

function exportedNames(plan: FeaturePlanDocument): string[] {
  return [...new Set([...plan.tasks, plan.integration].flatMap((task) => [...(task.exports ?? [])]))].sort();
}
