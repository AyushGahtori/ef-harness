/** PlanningStage: plan preview and export of plan views. */

import fs from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  FeaturePlanDatabase,
  KnowledgeViewExporter,
  MemoryKnowledgeViewSource,
  PlanPreviewBuilder,
  planRequestFromMasterPlan,
  renderGoldPlanPack,
  type FeaturePlanDocument,
  type MasterPlan,
  type ViewEdge,
  type ViewNode,
} from "@ef-harness/planner";
import { describePlanArtifact } from "../diagnostics/live-activity.js";
import type {
  CompiledTaskSummary,
  DependencyGraphSummary,
  ExportedPlanFiles,
  LeafTaskPlanSummary,
  PlanningStage,
  PlanPreviewSummary,
  TraceabilityVerificationSummary,
} from "./planning-stage.js";
import {
  isHeldBackCase,
  parseJsonRecord,
  readCheckpointDraft,
  readFeaturePlanFiles,
} from "./planning-stage-support.js";

export function buildPlanPreview(
  self: PlanningStage,
  masterPlan: MasterPlan,
  compiledTasks: readonly CompiledTaskSummary[],
  workItemId: string,
): PlanPreviewSummary {
  const builder = new PlanPreviewBuilder();
  const wave1Tasks = compiledTasks.filter((t) => t.band === "wave1");
  const extraWave1Tasks = wave1Tasks.map((task) => ({
    id: task.taskId,
    title: task.title,
    featureId: task.featureId,
    featureTitle: masterPlan.features.find((f) => f.id === task.featureId)?.title ?? task.featureId,
    phase: "wave1" as const,
    writeScope: task.writeScope,
    dependsOn: task.dependsOn,
    balancedLevel: task.level,
    safetyFloor: task.level,
    criticalPath: task.taskId.startsWith("integration-"),
    juniorCostMicroUsd: 30_000n,
    juniorCostPpm: 500,
    durationMinutes: task.taskId.startsWith("integration-") ? 25 : 20,
  }));

  const built = builder.build({
    ...planRequestFromMasterPlan(masterPlan, { workItemId, extraWave1Tasks }),
    pricingAtMs: self.now(),
  });
  const tokenRows = self.modelGateway?.tokenLedger?.byStage() ?? [];
  const preview = tokenRows.length > 0 ? { ...built, tokenSummary: tokenRows } : built;

  return {
    preset: preview.preset,
    estimatedCrewCounts: preview.crewCounts,
    peakWorkers: preview.heft.peakWorkers,
    plannedCostLabel: preview.plannedCostLabel,
    projectedCostLabel: preview.projectedCostLabel,
    wallClockLabel: preview.wallClockLabel,
    projectedWallClockLabel: preview.projectedWallClockLabel,
    criticalPathMinutes: preview.heft.criticalPathMinutes,
    sequentialMinutes: preview.heft.sequentialMinutes,
    parallelSpeedupFactor: preview.heft.parallelSpeedupFactor,
    paperworkCapPercent: Math.round(preview.paperwork.capPpm / 10_000),
    preview,
  };
}

export async function exportPlanViews(
  self: PlanningStage,
  args: {
    readonly masterPlan: MasterPlan;
    readonly compiledTasks: readonly CompiledTaskSummary[];
    readonly dependencyGraph: DependencyGraphSummary;
    readonly traceability: TraceabilityVerificationSummary;
    readonly planPreview: PlanPreviewSummary;
    readonly leafPlan: LeafTaskPlanSummary;
    readonly plansExportDir: string;
  },
): Promise<ExportedPlanFiles> {
  const source = new MemoryKnowledgeViewSource();
  const nodeRows = self.stateDb.writer.all(
    `SELECT id, kind, version, content_hash, title, text, fields, status, feature, basis, owner_role, created_rev, updated_rev
       FROM nodes WHERE status IN ('draft', 'active') ORDER BY id`,
  ) as readonly Record<string, unknown>[];

  let maxRev = 0;
  for (const row of nodeRows) {
    const updatedRev =
      typeof row.updated_rev === "number" ? row.updated_rev : Number(row.updated_rev);
    const createdRev =
      typeof row.created_rev === "number" ? row.created_rev : Number(row.created_rev);
    maxRev = Math.max(maxRev, updatedRev, createdRev);
    const status =
      row.status === "draft" || row.status === "retired" || row.status === "superseded"
        ? row.status
        : "active";
    const viewNode: ViewNode = {
      id: String(row.id),
      kind: String(row.kind),
      version: typeof row.version === "number" ? row.version : Number(row.version),
      contentHash: String(row.content_hash),
      title: String(row.title),
      text: typeof row.text === "string" ? row.text : "",
      fields: parseJsonRecord(row.fields),
      status,
      feature: typeof row.feature === "string" ? row.feature : null,
      basis: typeof row.basis === "string" ? row.basis : null,
      ownerRole: typeof row.owner_role === "string" ? row.owner_role : null,
      createdRev,
      updatedRev,
    };
    source.upsertNode(viewNode);
  }

  const edgeRows = self.stateDb.writer.all(
    `SELECT src, type, dst, dst_version_pin, valid_from_rev, valid_to_rev
       FROM edges WHERE valid_to_rev IS NULL ORDER BY src, type, dst`,
  ) as readonly Record<string, unknown>[];
  const viewEdges: ViewEdge[] = edgeRows.map((row) => ({
    src: String(row.src),
    type: String(row.type),
    dst: String(row.dst),
    dstVersionPin: typeof row.dst_version_pin === "number" ? row.dst_version_pin : null,
    validFromRev:
      typeof row.valid_from_rev === "number" ? row.valid_from_rev : Number(row.valid_from_rev),
    validToRev: null,
  }));
  source.replaceEdges(viewEdges);
  source.setRevision(Math.max(1, maxRev));

  await mkdir(self.workspaceDir, { recursive: true });
  const hasGit = fs.existsSync(path.join(self.workspaceDir, ".git"));
  const exporter = new KnowledgeViewExporter({
    projectRoot: self.workspaceDir,
    source,
    ...(hasGit ? {} : { git: async () => path.join(".harness", ".git-exclude") }),
  });
  const exportResult = await exporter.exportAll();
  const viewsDir = path.join(self.workspaceDir, ".harness", "views");

  const savedPlans = readFeaturePlanFiles(
    path.join(args.plansExportDir, "features"),
    (event, error) => self.warn(event, error),
  );
  fs.rmSync(args.plansExportDir, { recursive: true, force: true });
  await mkdir(args.plansExportDir, { recursive: true });
  const written = renderGoldPlanPack(args.plansExportDir, {
    nodes: nodeRows.map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      title: String(row.title),
      text: typeof row.text === "string" ? row.text : "",
      status: String(row.status),
      fields: parseJsonRecord(row.fields),
    })),
    draft: readCheckpointDraft(path.dirname(self.stateDb.databasePath), (event, error) =>
      self.warn(event, error),
    ),
    featurePlans: savedPlans,
    tasks: args.compiledTasks.map((task) => ({
      id: task.taskId,
      title: task.title,
      level: task.level,
      writeScope: [...task.writeScope],
      featureId: task.featureId,
      band: task.band,
      dependsOn: [...task.dependsOn],
    })),
    traceabilityPassed: args.traceability.passed,
    masterPlan: args.masterPlan,
  });
  for (const filePath of written) self.emitCreatedFile(filePath);

  const markdownFiles: string[] = [];
  const mermaidFiles: string[] = [];

  for (const filePath of [...exportResult.written, ...exportResult.unchanged]) {
    if (filePath === ".manifest.json") continue;
    const abs = path.join(viewsDir, filePath);
    if (exportResult.written.includes(filePath)) self.emitCreatedFile(abs);
    if (filePath.endsWith(".md")) markdownFiles.push(abs);
    else if (filePath.endsWith(".mmd")) mermaidFiles.push(abs);
  }
  for (const filePath of written) {
    if (filePath.endsWith(".md")) markdownFiles.push(filePath);
    else if (filePath.endsWith(".mmd")) mermaidFiles.push(filePath);
  }

  const uniqueMd = [...new Set(markdownFiles)].sort((a, b) => a.localeCompare(b));
  const uniqueMmd = [...new Set(mermaidFiles)].sort((a, b) => a.localeCompare(b));
  return {
    viewsDir,
    plansDir: args.plansExportDir,
    markdown: uniqueMd,
    mermaid: uniqueMmd,
    all: [...uniqueMd, ...uniqueMmd],
  };
}

export function rehydrateHiddenChecks(
  self: PlanningStage,
  featureDb: FeaturePlanDatabase,
  featureId: string,
  hiddenChecks: readonly unknown[] | undefined,
): void {
  if (!hiddenChecks || hiddenChecks.length === 0) return;
  if (featureDb.listHidden(featureId).length > 0) return;
  for (const item of hiddenChecks) {
    if (!isHeldBackCase(item)) continue;
    try {
      featureDb.upsertHidden(item, featureId, self.now());
    } catch {
      // A stored check that no longer matches the sealer stays out of the fresh database.
    }
  }
}

export function writeFeaturePlanFile(
  self: PlanningStage,
  featureId: string,
  plan: FeaturePlanDocument,
): void {
  try {
    const dir = path.join(self.workspaceDir, ".ef-harness", "plans", "features");
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, `${featureId}.json`);
    fs.writeFileSync(filePath, JSON.stringify(plan, null, 2), "utf8");
    self.emitCreatedFile(filePath);
  } catch {
    // The checkpoint already holds the plan if the workspace file cannot be written.
  }
}

export function emitCreatedFile(self: PlanningStage, filePath: string): void {
  if (!self.onActivity) return;
  try {
    const absolute = path.resolve(filePath);
    const relativePath = path.relative(self.workspaceDir, absolute).replaceAll("\\", "/");
    const described = describePlanArtifact(relativePath);
    self.onActivity({
      type: "artifact.file_created",
      payload: {
        projectId: self.stateDb.projectId,
        stage: described.stage,
        kind: described.kind,
        filePath: absolute,
        relativePath,
        label: described.label,
        createdAt: self.now(),
      },
    });
  } catch {
    // A file-list listener must not fail plan export.
  }
}

function formatPlanSummaryMarkdown(
  masterPlan: MasterPlan,
  compiledTasks: readonly CompiledTaskSummary[],
  traceability: TraceabilityVerificationSummary,
  preview: PlanPreviewSummary,
  leafPlan: LeafTaskPlanSummary,
): string {
  const phase0 = compiledTasks.filter((t) => t.band === "phase0");
  const waveTasks = compiledTasks.filter((t) => t.band !== "phase0");
  const waveNumbers = [...new Set(waveTasks.map((t) => t.waveIndex ?? 1))].sort((a, b) => a - b);
  const waveSections: string[] = [];
  for (const waveNum of waveNumbers) {
    const tasksInWave = waveTasks.filter((t) => (t.waveIndex ?? 1) === waveNum);
    waveSections.push(`## Wave ${String(waveNum)} Compiled Tasks`, "");
    for (const task of tasksInWave) {
      waveSections.push(
        `- **${task.taskId}** [${task.featureId}] (${task.level}): ${task.title} — sha: \`${task.sliceSha256.slice(0, 12)}\``,
      );
    }
    waveSections.push("");
  }
  const lines = [
    `# Master Plan (${masterPlan.planId})`,
    "",
    `- **Project:** ${masterPlan.projectId} (${masterPlan.projectKind})`,
    `- **Walking Skeleton:** ${masterPlan.walkingSkeletonFeatureId}`,
    `- **Crew Preset:** ${preview.preset} (peak workers: ${String(preview.peakWorkers)})`,
    `- **Estimated Planned Cost:** ${preview.plannedCostLabel}`,
    `- **Estimated Wall Clock:** ${preview.wallClockLabel} (critical path: ${String(preview.criticalPathMinutes)}m, speedup: ${String(preview.parallelSpeedupFactor)}x)`,
    `- **Traceability:** ${traceability.passed ? "PASSED" : "FAILED"} (visible checks: ${String(traceability.visibleCheckCount)}, sealed checks: ${String(traceability.sealedCheckCount)})`,
    "",
    "## Build Budget",
    "",
    `- **Leaf tasks:** ${String(leafPlan.leafTaskCount)} of a ${String(leafPlan.maxLeafTasksTotal)}-leaf wave ceiling (${String(leafPlan.maxLeafTasksPerFeature)} per feature); ${String(leafPlan.requirementSpecCount)} requirement specs traced through ${String(leafPlan.requirementGroupCount)} slice groups.`,
    `- **Merged slices:** ${String(leafPlan.mergedLeafCount)}${leafPlan.mergedLeafCount > 0 ? " (smallest slices rolled up to respect the ceiling; every requirement and check preserved)" : ""}`,
    `- **Planning time:** ${String(leafPlan.planningElapsedMs)} ms of a ${String(leafPlan.planningDeadlineMs)} ms deadline${leafPlan.deadlineExceeded ? " (EXCEEDED: task brief expansion stopped early, traceability intact)" : ""}`,
    ...leafPlan.features.map(
      (feature) =>
        `- **Slice plan ${feature.featureId}:** ${String(feature.sliceCount)} matrix slice(s) -> ${String(feature.sliceTaskCount)} slice task(s) -> ${String(feature.leafTaskCount)} leaf task(s) for ${String(feature.requirementCount)} requirement(s)`,
    ),
    ...leafPlan.warnings.map((warning) => `- **Warning:** ${warning}`),
    "",
    "## Phase 0 Foundation Recipes",
    "",
    ...phase0.map(
      (task) =>
        `- **${task.taskId}** (${task.level}): ${task.title} — scope: \`${task.writeScope.join(", ")}\``,
    ),
    "",
    ...waveSections,
  ];
  return lines.join("\n");
}

function formatDependencyMermaid(graph: DependencyGraphSummary): string {
  const lines = ["flowchart LR"];
  for (const feature of graph.features) {
    const safeId = feature.id.replace(/[^A-Za-z0-9_]/g, "_");
    lines.push(`  ${safeId}["${feature.id}: ${feature.title.replaceAll('"', "'")}"]`);
  }
  for (const feature of graph.features) {
    const src = feature.id.replace(/[^A-Za-z0-9_]/g, "_");
    for (const dep of feature.dependsOn) {
      const dst = dep.replace(/[^A-Za-z0-9_]/g, "_");
      lines.push(`  ${src} -->|depends_on| ${dst}`);
    }
  }
  for (const task of graph.tasks) {
    const safeId = task.id.replace(/[^A-Za-z0-9_]/g, "_");
    lines.push(`  ${safeId}["${task.id}"]`);
    for (const dep of task.dependsOn) {
      const dst = dep.replace(/[^A-Za-z0-9_]/g, "_");
      lines.push(`  ${safeId} -->|depends_on| ${dst}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
