/** PlanningStage: plan preview and export of plan views. */

import { ownTestCommand } from "./own-test-command.js";
import fs from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { plansOfDesign } from "./planning-task-records.js";
import {
  FeaturePlanDatabase,
  KnowledgeViewExporter,
  linkProductDoc,
  MemoryKnowledgeViewSource,
  PlanPreviewBuilder,
  planRequestFromMasterPlan,
  renderGoldPlanPack,
  type FeaturePlanDocument,
  type GoldPlanInput,
  type MasterPlan,
  type ViewEdge,
  type ViewNode,
} from "@ef-harness/planner";
import { describePlanArtifact } from "../diagnostics/live-activity.js";
import { countActiveChecks, repairPlanUnitChecks, validatePlanChecks } from "../execution/acceptance-checks.js";
import { draftFiles } from "./draft-files.js";
import { noteUnbuilt } from "./product-plan-stage.js";
import { authorDesignDocuments, needsAuthoredDocuments } from "./planning-doc-author.js";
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
  // F1 (B1): auto-repair bare-function unit checks to file path + export, and surface any remaining invalid checks.
  try {
    repairPlanUnitChecks(self.stateDb);
  } catch {
    // Non-fatal if DB is read-only or in-memory stub without nodes table.
  }
  // Null when the checks could not be read: the screen then says "Not run", never "Passed".
  let checkCount: number | null = null;
  const invalidChecks = (() => {
    try {
      const invalid = validatePlanChecks(self.stateDb);
      checkCount = countActiveChecks(self.stateDb);
      return invalid;
    } catch {
      return [];
    }
  })();
  const tokenRows = self.modelGateway?.tokenLedger?.byStage() ?? [];
  const preview = {
    ...built,
    ...(tokenRows.length > 0 ? { tokenSummary: tokenRows } : {}),
    ...(invalidChecks.length > 0 ? { invalidChecks } : {}),
    ...(checkCount !== null ? { checkCount } : {}),
  };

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
  const viewFileCount = exportResult.written.filter((filePath) => filePath !== ".manifest.json").length;
  if (viewFileCount > 0) {
    self.onPipelineActivity?.({ stage: "planning", kind: "file", status: "done", text: `Wrote ${String(viewFileCount)} plan view files` });
  }

  const savedPlans = plansOfDesign(
    self.stateDb,
    readFeaturePlanFiles(path.join(args.plansExportDir, "features"), (event, error) => self.warn(event, error)),
  );
  fs.rmSync(args.plansExportDir, { recursive: true, force: true });
  await mkdir(args.plansExportDir, { recursive: true });
  const productPlan = noteUnbuilt(self.stateDb, savedPlans);
  const goldInput: GoldPlanInput = {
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
    ...ownTestCommand(self.stateDb, self.workspaceDir),
    masterPlan: args.masterPlan,
    ...(productPlan ? { product: productPlan } : {}),
  };
  self.planInput = goldInput;
  removeDroppedFeatureFiles(self.workspaceDir, args.compiledTasks.map((task) => task.featureId));
  const written = renderGoldPlanPack(args.plansExportDir, goldInput);
  for (const filePath of written) self.emitCreatedFile(filePath);
  emitPlanFileActivity(self, written, args.plansExportDir);

  // The structured plan is already written. The model turns it into the design documents, once, when the plan is
  // final (writeDesignDocuments): a plan that is walked and repaired after this is not paid for twice.
  if (self.authorDesignDocs && !needsAuthoredDocuments(savedPlans.length, args.compiledTasks.length)) {
    self.onLog?.("info", "planning.docs.skipped", { reason: "small app: the documents rendered from the plan are kept" });
    self.designDocsDue = null;
  } else if (self.authorDesignDocs) {
    self.designDocsDue = { plansDir: args.plansExportDir, input: goldInput, revision: args.masterPlan.planId };
  }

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

/** What code draws from the plan itself: tables and lists a retelling loses. */
const DRAWN = ["Screens", "How people get around", "Browser and server", "Shared building blocks", "Quality targets"];

/** The model's ARCHITECTURE.md with the drawn sections it does not have, before its closing sections. */
export function withDrawnSections(written: string, drawn: string): string {
  const sections = (text: string): string[] => text.replaceAll("\r\n", "\n").split(/^(?=## )/m);
  const titleOf = (section: string): string => /^## (.+)/.exec(section)?.[1]?.trim() ?? "";
  const out = sections(written);
  const has = new Set(out.map(titleOf));
  const missing = sections(drawn).filter((section) => DRAWN.includes(titleOf(section)) && !has.has(titleOf(section)));
  if (missing.length === 0) return written;
  const end = out.findIndex((section) => /^(?:Open questions|Where to go next)/.test(titleOf(section)));
  out.splice(end < 0 ? out.length : end, 0, ...missing);
  return `${out.map((section) => section.trim()).join("\n\n")}\n`;
}

/** The design documents of the last plan written, by the model. Nothing to do when none is due. */
export async function writeDesignDocuments(self: PlanningStage, signal?: AbortSignal): Promise<void> {
  const due = self.designDocsDue;
  if (!due) return;
  self.designDocsDue = null;
  const file = path.join(due.plansDir, "ARCHITECTURE.md");
  const drawn = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  await authorDesignDocuments({
    stateDb: self.stateDb,
    modelGateway: self.modelGateway,
    now: self.now,
    ...due,
    projectTitle: self.stateDb.getMeta("project_title") ?? undefined,
    signal,
    onLog: self.onLog,
    onPipelineActivity: self.onPipelineActivity,
  });
  if (drawn !== "") fs.writeFileSync(file, withDrawnSections(fs.readFileSync(file, "utf8"), drawn), "utf8");
  // A rewritten ARCHITECTURE.md or master-plan.md keeps the link.
  linkProductDoc(due.plansDir);
}

/**
 * One line per top-level plan file ("Wrote ARCHITECTURE.md"), and one summary line per folder: 70 task files read as
 * "Wrote 70 task files in tasks/", never 70 separate lines.
 */
function emitPlanFileActivity(self: PlanningStage, written: readonly string[], rootDir: string): void {
  const sink = self.onPipelineActivity;
  if (!sink) return;
  const folders = new Map<string, string[]>();
  for (const absolute of written) {
    const relative = path.relative(rootDir, absolute).replaceAll("\\", "/");
    const slash = relative.indexOf("/");
    if (slash < 0) {
      const projectPath = path.relative(self.workspaceDir, absolute).replaceAll("\\", "/");
      sink({ stage: "planning", kind: "file", status: "done", path: projectPath, text: `Wrote ${relative}` });
      continue;
    }
    const folder = relative.slice(0, slash);
    folders.set(folder, [...(folders.get(folder) ?? []), relative]);
  }
  for (const [folder, files] of folders) {
    const noun = folder === "tasks" ? "task files" : "files";
    sink({ stage: "planning", kind: "file", status: "done", text: `Wrote ${String(files.length)} ${noun} in ${folder}/` });
  }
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
    // Called for a feature planned now and for one resumed from the checkpoint, so both have a draft.
    draftFiles(self.workspaceDir).feature(plan);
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

/** A changed plan drops features: their journeys and views in the folder go too, so nothing reads them as current. */
function removeDroppedFeatureFiles(workspaceDir: string, featureIds: readonly string[]): void {
  if (featureIds.length === 0) return;
  const listed = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
  const journeys = path.join(workspaceDir, "features");
  for (const id of listed(journeys)) {
    const file = path.join(journeys, id, "journey.test.mjs");
    if (!id.startsWith("F-") || featureIds.includes(id) || !fs.existsSync(file)) continue;
    fs.rmSync(file);
    if (listed(path.join(journeys, id)).length === 0) fs.rmdirSync(path.join(journeys, id));
  }
  const views = path.join(workspaceDir, ".harness", "views", "features");
  // The view export also writes features an earlier design had.
  const current = new Set(featureIds.map((id) => `${id.toLowerCase()}.md`));
  for (const name of listed(views)) if (/^f-.*\.md$/i.test(name) && !current.has(name.toLowerCase())) fs.rmSync(path.join(views, name));
}
