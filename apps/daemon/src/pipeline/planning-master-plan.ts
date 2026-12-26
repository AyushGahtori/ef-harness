/** PlanningStage: master-plan compilation and idempotent commit helpers. */

import { bindKnowledgeGraph } from "@ef-harness/db";
import { runCommandAsync } from "../bootstrap/exec-file-async.js";
import {
  alsoInFeatureLine,
  FeaturePlanDatabase,
  MasterPlanStore,
  PHASE0_FOUNDATION,
  RULE_CATALOG,
  ledgerRows,
  matchingRules,
  type BrownfieldName,
  type CompilationInput,
  type CompiledTaskBrief,
  type FeaturePlanDocument,
  type MasterPlan,
  type MustBandOversizeRefusal,
  type OwnershipMap,
  type PlanCheck,
  type PlanFeature,
  type PlanRequirement,
  type PlanTask,
  type SealReceipt,
  type SliceEdge,
  type SliceGraph,
  type SliceNode,
  type WorkerTier,
} from "@ef-harness/planner";
import type {
  CompiledTaskSummary,
  DependencyGraphSummary,
  PlanningFeatureSpec,
  PlanningRequirementSpec,
  PlanningStage,
} from "./planning-stage.js";
import { encodeBigInts, parseJsonRecord } from "./planning-stage-support.js";
import { expandRequirementIds, isRequirementGroupId } from "./planning-leaf-tasks.js";
import { leafResponsibilities } from "./planning-gate-repair.js";

/** Persists the ownership map as node `plan:ownership` so later stages and the renderer can read it. */
export function storeOwnershipNode(self: PlanningStage, map: OwnershipMap, plan: MasterPlan): void {
  const kg = bindKnowledgeGraph(self.stateDb);
  const exists =
    (
      self.stateDb.writer.all("SELECT id FROM nodes WHERE id = ?", [
        "plan:ownership",
      ]) as readonly unknown[]
    ).length > 0;
  if (exists) return;
  kg.commitChangeSet({
    origin: "planner",
    author: "ownership-map@1",
    summary: `ownership map for ${plan.planId}`,
    nodes: [
      {
        op: "create",
        id: "plan:ownership",
        kind: "plan",
        title: "Ownership map",
        text: JSON.stringify({
          endpointOwner: Object.fromEntries(map.endpointOwner),
          entityWriter: Object.fromEntries(map.entityWriter),
          featureEdges: map.featureEdges,
          skippedEdges: map.skippedEdges,
          foundation: map.foundation,
        }),
        status: "active",
        fields: { record: "ownership_map", planId: plan.planId },
      },
    ],
    edges: [],
  });
}

export function commitMasterPlanIdempotent(self: PlanningStage, plan: MasterPlan): void {
  const existingIds = new Set<string>();
  const rows = self.stateDb.writer.all("SELECT id FROM nodes") as readonly Record<
    string,
    unknown
  >[];
  for (const row of rows) {
    if (typeof row.id === "string") existingIds.add(row.id);
  }
  const anyCollision =
    existingIds.has(plan.planId) ||
    plan.features.some((f) => existingIds.has(f.id)) ||
    plan.phase0.some((r) => existingIds.has(r.id));

  if (!anyCollision) {
    MasterPlanStore.fromState(self.stateDb).commit(plan);
    return;
  }

  const kg = bindKnowledgeGraph(self.stateDb);
  const payload = JSON.stringify(encodeBigInts(plan));
  const nodesToCreate: Array<{
    op: "create";
    id: string;
    kind: string;
    title: string;
    text: string;
    status: "active";
    fields: Record<string, unknown>;
  }> = [];

  if (!existingIds.has(plan.planId)) {
    nodesToCreate.push({
      op: "create",
      id: plan.planId,
      kind: "plan",
      title: plan.planId,
      text: payload,
      status: "active",
      fields: {
        projectId: plan.projectId,
        createdAt: plan.createdAt,
        record: "master_plan",
        committed: true,
      },
    });
  }
  for (const feature of plan.features) {
    if (existingIds.has(feature.id)) continue;
    nodesToCreate.push({
      op: "create",
      id: feature.id,
      kind: "feature",
      title: feature.title,
      text: feature.title,
      status: "active",
      fields: { feature: feature.id, title: feature.title },
    });
  }
  for (const recipe of plan.phase0) {
    if (existingIds.has(recipe.id)) continue;
    nodesToCreate.push({
      op: "create",
      id: recipe.id,
      kind: "task",
      title: recipe.title,
      text: recipe.title,
      status: "active",
      fields: {
        feature: plan.walkingSkeletonFeatureId,
        level: recipe.level,
        stage: recipe.stage,
        write_scope: recipe.writeScope,
      },
    });
  }

  const existingEdges = new Set<string>();
  const edgeRows = self.stateDb.writer.all(
    "SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL",
  ) as readonly Record<string, unknown>[];
  for (const row of edgeRows) {
    if (
      typeof row.src === "string" &&
      typeof row.type === "string" &&
      typeof row.dst === "string"
    ) {
      existingEdges.add(`${row.src}\u0000${row.type}\u0000${row.dst}`);
    }
  }

  const edgesToCreate: Array<{ op: "create"; src: string; type: string; dst: string }> = [];
  const candidateEdges = [
    ...plan.features.flatMap((feature) =>
      feature.dependsOn.map((dep) => ({ src: feature.id, type: "depends_on", dst: dep })),
    ),
    ...plan.phase0.flatMap((recipe) =>
      recipe.dependsOn.map((dep) => ({ src: recipe.id, type: "depends_on", dst: dep })),
    ),
  ];
  for (const edge of candidateEdges) {
    const key = `${edge.src}\u0000${edge.type}\u0000${edge.dst}`;
    if (existingEdges.has(key)) continue;
    existingEdges.add(key);
    edgesToCreate.push({ op: "create", ...edge });
  }

  const committedRev =
    nodesToCreate.length > 0 || edgesToCreate.length > 0
      ? kg.commitChangeSet({
          origin: "planner",
          author: "master-planner@1",
          summary: `master plan ${plan.planId}`,
          nodes: nodesToCreate,
          edges: edgesToCreate,
        }).rev
      : kg.currentRevision();

  self.stateDb.writer.transaction(() => {
    for (const feature of plan.features) {
      const wave = plan.waves.find((item) => item.featureIds.includes(feature.id));
      self.stateDb.writer.run(
        `INSERT INTO feature_runtime(feature, state, wave, epoch, updated_rev)
         VALUES (?, 'PLANNED', ?, 0, ?)
         ON CONFLICT(feature) DO NOTHING`,
        [feature.id, wave ? wave.index : null, committedRev],
      );
    }
    for (const recipe of plan.phase0) {
      self.stateDb.writer.run(
        `INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev)
         VALUES (?, ?, 'DRAFTED', ?, 0, 0, ?)
         ON CONFLICT(task) DO NOTHING`,
        [recipe.id, plan.walkingSkeletonFeatureId, recipe.level, committedRev],
      );
    }
    if (plan.currencyCode !== "usd") {
      self.stateDb.writer.run(
        `INSERT INTO currencies(code, unit, scale) VALUES (?, 'ppm of window share', 1000000)
         ON CONFLICT(code) DO NOTHING`,
        [plan.currencyCode],
      );
    }
    for (const row of ledgerRows(plan)) {
      const limit = Number(
        row.limitUnits > BigInt(Number.MAX_SAFE_INTEGER)
          ? BigInt(Number.MAX_SAFE_INTEGER)
          : row.limitUnits,
      );
      self.stateDb.writer.run(
        `INSERT INTO budgets(
           scope_kind, scope_id, currency, limit_units, reserved_units, spent_units, closed, parent_kind, parent_id
         ) VALUES (?, ?, ?, ?, 0, 0, 0, ?, ?)
         ON CONFLICT(scope_kind, scope_id, currency) DO NOTHING`,
        [row.scopeKind, row.scopeId, row.currency, limit, row.parentKind, row.parentId],
      );
    }
  });
}

export function buildCompilationInput(
  self: PlanningStage,
  args: {
    readonly masterPlan: MasterPlan;
    readonly wave1Specs: readonly PlanningFeatureSpec[];
    readonly featurePlans: readonly FeaturePlanDocument[];
    readonly sealReceipts: readonly SealReceipt[];
    readonly featureDb: FeaturePlanDatabase;
    readonly requirementsInput: readonly PlanningRequirementSpec[];
    readonly totalBudgetMicroUsd: number;
    readonly platform: "windows" | "posix";
    readonly planEpoch: number;
    readonly compiledAt: string;
    readonly omittedChecks: ReadonlySet<string>;
    readonly requirementGroups: ReadonlyMap<string, readonly string[]>;
    readonly brownfieldNames: readonly BrownfieldName[];
  },
): CompilationInput {
  const wave1Ids = new Set(args.wave1Specs.map((f) => f.id));
  const features: PlanFeature[] = args.wave1Specs.map((f) => ({
    id: f.id,
    title: f.title,
    dependsOn: (f.dependsOn ?? []).filter((dep) => wave1Ids.has(dep)),
    active: true,
  }));

  const reqSpecById = new Map(args.requirementsInput.map((req) => [req.id, req]));
  const tasks: PlanTask[] = [];
  const checks: PlanCheck[] = [];

  for (const planDoc of args.featurePlans) {
    for (const task of [...planDoc.tasks, planDoc.integration]) {
      const isIntegration = task.taskType === "feature_integration";
      const level = task.level === "Senior" || task.level === "Principal" ? "senior" : "junior";
      const implementedRequirementIds = expandRequirementIds(
        task.requirementIds,
        args.requirementGroups,
      );
      const matchedRules = matchingRules(task.touches, RULE_CATALOG)
        .map((rule) => rule.id)
        .filter((id) => /^X-\d+$/.test(id));
      const obeys =
        isIntegration && implementedRequirementIds.length === 0
          ? matchedRules.length > 0
            ? matchedRules
            : ["X-11"]
          : [];
      tasks.push({
        id: task.id,
        featureId: planDoc.featureId,
        title: task.goal,
        taskKind: isIntegration ? "integration" : "leaf",
        level,
        writeScope: task.writeScope,
        primaryFiles: task.files,
        responsibilities: leafResponsibilities(task),
        touches: task.touches,
        mustBandTokens: 400,
        mustTokenAttribution: implementedRequirementIds.map((reqId) => ({
          nodeId: reqId,
          tokens: 200,
        })),
        mustBandRuleIds: matchedRules,
        implements: implementedRequirementIds,
        obeys,
        handlesEdgeCases: [],
        dependsOn: task.dependsOn,
        names: [],
        mutatesSharedContract: false,
        createsMigration: false,
        migrationIntentSlot: null,
        estimatedMinCostMicroUsd: 1_000,
        generatedScaffold: false,
      });

      for (const check of task.checks) {
        const checkRequirementIds = expandRequirementIds(
          check.requirementIds,
          args.requirementGroups,
        );
        const filteredReqs = checkRequirementIds.filter((id) => !args.omittedChecks.has(id));
        if (checkRequirementIds.length > 0 && filteredReqs.length === 0) continue;
        checks.push({
          id: check.id,
          featureId: planDoc.featureId,
          requirementIds: filteredReqs,
          visibility: "visible",
        });
      }
    }

    for (const sealed of args.featureDb.listHidden(planDoc.featureId)) {
      const sealedRequirementIds = expandRequirementIds(
        [sealed.requirementId],
        args.requirementGroups,
      ).filter((id) => !args.omittedChecks.has(id));
      if (sealedRequirementIds.length === 0) continue;
      checks.push({
        id: sealed.id,
        featureId: planDoc.featureId,
        requirementIds: sealedRequirementIds,
        visibility: "sealed",
      });
    }
  }

  const requirements: PlanRequirement[] = [];
  const seenReqs = new Set<string>();
  for (const req of args.requirementsInput) {
    if (!wave1Ids.has(req.featureId)) continue;
    seenReqs.add(req.id);
    requirements.push({
      id: req.id,
      featureId: req.featureId,
      title: req.title,
      kind: req.nodeKind ?? "spec_item",
      active: true,
      risk: req.risk ?? "low",
      sensitivities: [...(req.sensitivities ?? [])],
      waived: false,
      waiverApprovedBy: null,
      waiverReason: null,
    });
  }

  const dbReqRows = self.stateDb.writer.all(
    `SELECT id, kind, title, status, feature, fields FROM nodes
      WHERE kind IN ('spec_item', 'edge_case', 'rule', 'journey') AND status = 'active'`,
  ) as readonly Record<string, unknown>[];
  for (const row of dbReqRows) {
    const id = String(row.id);
    if (seenReqs.has(id)) continue;
    // Leaf-group requirement nodes are planner bookkeeping, not requirements of record: their
    // member specs are already in `requirements` above and carry the implementing tasks.
    if (isRequirementGroupId(id)) continue;
    const fields = parseJsonRecord(row.fields);
    if (row.kind === "rule" && fields.system_rule === true) continue;
    if (fields.role === "spec_item" || fields.role === "edge_case" || fields.role === "journey") {
      continue;
    }
    const featureId =
      typeof row.feature === "string"
        ? row.feature
        : typeof fields.feature === "string"
          ? fields.feature
          : "";
    if (!featureId || featureId === PHASE0_FOUNDATION) continue;
    if (!wave1Ids.has(featureId)) continue;
    seenReqs.add(id);
    const spec = reqSpecById.get(id);
    const kind =
      row.kind === "edge_case" || row.kind === "rule" || row.kind === "journey"
        ? row.kind
        : "spec_item";
    requirements.push({
      id,
      featureId,
      title: String(row.title),
      kind,
      active: true,
      risk: spec?.risk ?? "low",
      sensitivities: [...(spec?.sensitivities ?? [])],
      waived: false,
      waiverApprovedBy: null,
      waiverReason: null,
    });
  }

  return {
    tasks,
    features,
    requirements,
    checks,
    contradictions: [],
    brownfieldNames: args.brownfieldNames,
    mustAsk: [],
    budget: {
      remainingProjectMicroUsd: args.totalBudgetMicroUsd,
      remainingWaveMicroUsd: args.totalBudgetMicroUsd,
    },
    waivers: [],
    sharedContractOwnerTaskIds: [],
    platform: args.platform,
    planEpoch: args.planEpoch,
    compiledAt: args.compiledAt,
  };
}

export function readSliceGraphBase(
  self: PlanningStage,
  epoch: number,
): { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] } {
  const nodeRows = self.stateDb.writer.all(
    `SELECT id, kind, version, content_hash, title, text, status, fields
       FROM nodes WHERE status = 'active' ORDER BY id`,
  ) as readonly Record<string, unknown>[];
  const nodes: SliceNode[] = nodeRows.map((row) => ({
    id: String(row.id),
    kind: String(row.kind),
    version: typeof row.version === "number" ? row.version : Number(row.version),
    contentHash: String(row.content_hash),
    title: String(row.title),
    text: typeof row.text === "string" ? row.text : "",
    status: String(row.status),
    fields: parseJsonRecord(row.fields) as SliceNode["fields"],
  }));

  const edgeRows = self.stateDb.writer.all(
    `SELECT src, type, dst, dst_version_pin
       FROM edges WHERE valid_to_rev IS NULL ORDER BY src, type, dst`,
  ) as readonly Record<string, unknown>[];
  const edges: SliceEdge[] = edgeRows.map((row) => ({
    src: String(row.src),
    type: String(row.type),
    dst: String(row.dst),
    dstVersionPin: typeof row.dst_version_pin === "number" ? row.dst_version_pin : null,
  }));
  void epoch;
  return { nodes, edges };
}

/** The workspace's HEAD commit, read without blocking the event loop. Falls back to "HEAD" when git cannot answer. */
export async function workspaceHead(self: PlanningStage): Promise<string> {
  const result = await runCommandAsync("git", ["rev-parse", "HEAD"], {
    cwd: self.workspaceDir,
    timeoutMs: 10_000,
  });
  const sha = result.stdout.trim();
  if (result.status === 0 && /^[0-9a-f]{40}$/i.test(sha)) return sha;
  if (result.status !== 0 && result.status !== null) {
    self.warn("planning-stage.workspace_head.failed", new Error(result.stderr.trim() || `git exited ${String(result.status)}`));
  }
  return "HEAD";
}

/**
 * The graph a task's brief is cut from: of the product plan items the task's group holds, only what it says it
 * delivers and the states of things; the rest is named in one line. The stored edges, which tracing reads, stay as
 * they are.
 */
export function deliveredSlice(
  base: { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] },
  taskId: string,
  delivers: readonly string[] | undefined,
): { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] } {
  if (!delivers || delivers.length === 0) return base;
  const kept = new Set(delivers);
  const items = new Set(base.nodes.filter((node) => node.fields.record_type === "product_plan_item").map((node) => node.id));
  const edges = base.edges.filter(
    (edge) => !(edge.src === taskId && edge.type === "implements" && items.has(edge.dst) && !kept.has(edge.dst) && !edge.dst.startsWith("LIFE-")),
  );
  const left = new Set(base.edges.filter((edge) => !edges.includes(edge)).map((edge) => edge.dst));
  if (left.size === 0) return { nodes: base.nodes, edges };
  const line = alsoInFeatureLine(base.nodes.filter((node) => left.has(node.id)).map((node) => node.title));
  return { nodes: base.nodes.map((node) => (node.id === taskId ? { ...node, text: `${node.text}\n${line}` } : node)), edges };
}

/**
 * A task's own words are its goal. They were once the last brief, so the next brief held that one whole: each planning
 * run made every brief longer, until a later run was refused as too big.
 */
export function withGoal(
  base: { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] },
  taskId: string,
  goal: string,
): { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] } {
  return { nodes: base.nodes.map((node) => (node.id === taskId ? { ...node, text: goal } : node)), edges: base.edges };
}

/** The same task without the text written for it. */
export function withoutDetail(
  base: { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] },
  taskId: string,
): { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] } {
  const bare = (node: SliceNode): SliceNode => ({ ...node, fields: Object.fromEntries(Object.entries(node.fields).filter(([key]) => key !== "detail")) });
  return { nodes: base.nodes.map((node) => (node.id === taskId ? bare(node) : node)), edges: base.edges };
}

export async function compileBriefSafe(
  self: PlanningStage,
  base: { readonly nodes: SliceNode[]; readonly edges: SliceEdge[] },
  project: {
    readonly projectId: string;
    readonly stackOverview: string;
    readonly universalRules: readonly string[];
  },
  taskId: string,
  tier: WorkerTier,
  writeScope: readonly string[],
): Promise<CompiledTaskBrief | MustBandOversizeRefusal | null> {
  const taskNode = base.nodes.find((node) => node.id === taskId);
  if (!taskNode) return null;
  const featureId = typeof taskNode.fields.feature === "string" ? taskNode.fields.feature : null;
  const graph: SliceGraph = {
    taskId,
    nodes: base.nodes,
    edges: base.edges,
    writeScope,
    readScope: ["src/**"],
    moduleCards: [],
    level:
      tier === "Principal"
        ? "principal"
        : tier === "Senior"
          ? "senior"
          : tier === "Mid"
            ? "mid"
            : "junior",
    featureId,
    baseBranch: "main",
    baseCommit: await self.workspaceHead(),
    epoch: 1,
  };
  return self.slicer.compileTaskBrief({ graph, project, tier });
}

export function persistCompiledTaskBrief(
  self: PlanningStage,
  taskId: string,
  info: {
    readonly band: "phase0" | "wave1";
    readonly waveIndex?: number;
    readonly step: string | null;
    readonly goal: string;
    readonly level: WorkerTier;
    readonly writeScope: readonly string[];
    readonly briefText: string;
    readonly sliceSha256: string;
    readonly compiledAt: string;
    readonly planEpoch: number;
    readonly packet: unknown;
    readonly durationMinutes: number;
    readonly juniorCostMicroUsd: number;
    readonly criticalPath: boolean;
  },
): void {
  const kg = bindKnowledgeGraph(self.stateDb);
  const existing = kg.getNode(taskId);
  if (existing) {
    const nextFields: Record<string, unknown> = {
      ...parseJsonRecord(existing.fields),
      band: info.band,
      ...(info.waveIndex !== undefined ? { wave: info.waveIndex } : {}),
      ...(info.step ? { step: info.step } : {}),
      balanced_level: info.level,
      safety_floor: info.level,
      critical_path: info.criticalPath,
      junior_cost_micro_usd: info.juniorCostMicroUsd,
      duration_minutes: info.durationMinutes,
      write_scope: [...info.writeScope],
      compiled_slice_sha256: info.sliceSha256,
      compiled_at: info.compiledAt,
      plan_epoch: info.planEpoch,
      compiled_brief_text: info.briefText,
      ...(info.packet ? { brief_packet: info.packet } : {}),
    };
    kg.commitChangeSet({
      origin: "planner",
      author: "graph-compiler@1",
      summary: `compiled brief for ${taskId}`,
      nodes: [
        {
          op: "update",
          id: taskId,
          class: "compatible",
          title: existing.title,
          text: info.goal,
          fields: nextFields,
        },
      ],
    });
  }

  const rev = kg.currentRevision();
  // What is built and still asks for the same work stays built: planning again must not build it a second time.
  const built = existing !== null && existing !== undefined && sameWork(parseJsonRecord(existing.fields).brief_packet, info.packet);
  self.stateDb.writer.run(
    `UPDATE task_runtime SET state = CASE WHEN ? AND state IN ('ACCEPTED', 'MERGED_TO_FEATURE') THEN state ELSE 'READY' END, level = ?, updated_rev = ? WHERE task = ?`,
    [built ? 1 : 0, info.level, rev, taskId],
  );
}

/** Without what another feature's change moves: group numbers, and the list of all a person may do. */
const ownWords = (value: unknown): string => String(value).replace(/LEAFGROUP-\d+/g, "LEAFGROUP").replace(/ May: [^.]*\./g, "");

/** Whether two briefs ask a worker for the same: the goal, the files, the checks and every line it must meet. */
function sameWork(before: unknown, after: unknown): boolean {
  const work = (packet: unknown): string | null => {
    const brief = packet as { readonly goal?: unknown; readonly write_scope?: unknown; readonly checks_visible?: unknown; readonly checks_hidden_count?: unknown; readonly must?: readonly { readonly id?: unknown; readonly text?: unknown }[] } | null | undefined;
    return brief?.must ? JSON.stringify([brief.goal, brief.write_scope, brief.checks_visible, brief.checks_hidden_count, brief.must.map((item) => [ownWords(item.id), ownWords(item.text)])]) : null;
  };
  const was = work(before);
  return was !== null && was === work(after);
}

export function buildDependencyGraph(
  self: PlanningStage,
  masterPlan: MasterPlan,
  compiledTasks: readonly CompiledTaskSummary[],
): DependencyGraphSummary {
  const taskIds = new Set(compiledTasks.map((t) => t.taskId));
  const edgeRows = self.stateDb.writer.all(
    "SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL ORDER BY src, type, dst",
  ) as readonly Record<string, unknown>[];
  const edges = edgeRows
    .filter(
      (row) =>
        typeof row.src === "string" && typeof row.type === "string" && typeof row.dst === "string",
    )
    .map((row) => ({ src: String(row.src), type: String(row.type), dst: String(row.dst) }));

  return {
    features: masterPlan.features.map((f) => ({
      id: f.id,
      title: f.title,
      dependsOn: [...f.dependsOn],
    })),
    tasks: compiledTasks.map((t) => ({
      id: t.taskId,
      featureId: t.featureId,
      dependsOn: t.dependsOn.filter((dep) => taskIds.has(dep)),
    })),
    edges,
  };
}
