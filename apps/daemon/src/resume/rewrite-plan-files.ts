/**
 * N7: a missing plan file is a missing export, not missing work. The files are written again from the
 * database with no model call. Files that still exist are left exactly as they are.
 */
import { ownTestCommand } from "../pipeline/own-test-command.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProjectStateDb } from "@ef-harness/db";
import { renderGoldPlanPack, type GoldPlanInput } from "@ef-harness/planner";
import { readProductPlan } from "../pipeline/product-plan-stage.js";
import { readPersistedPlan } from "../pipeline/pipeline-plan-snapshot.js";
import { parseJsonRecord, readCheckpointDraft } from "../pipeline/planning-stage-support.js";
import { loadCheckpoint } from "./checkpoint-store.js";

export function planFilesDir(workspaceDir: string): string {
  return path.join(workspaceDir, ".ef-harness", "plans");
}

function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

/** Writes the plan files that are missing and returns their paths relative to the plans folder. */
export function rewritePlanFiles(args: {
  readonly stateDb: ProjectStateDb;
  readonly workspaceDir: string;
  readonly workItemId: string;
}): readonly string[] {
  const plan = readPersistedPlan(args.stateDb);
  if (plan.tasks.length === 0) return [];
  const rows = args.stateDb.writer.all(
    "SELECT id, kind, title, text, fields, status FROM nodes WHERE status IN ('draft', 'active') ORDER BY id",
  ) as readonly Record<string, unknown>[];
  const dataDir = path.dirname(args.stateDb.databasePath);
  const loaded = loadCheckpoint(dataDir, args.workItemId);
  const completed = loaded.ok ? (loaded.checkpoint.stages.planning?.completedFeatures ?? {}) : {};
  const productPlan = readProductPlan(args.stateDb);
  const input: GoldPlanInput = {
    ...(productPlan ? { product: productPlan } : {}),
    nodes: rows.map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      title: String(row.title),
      text: typeof row.text === "string" ? row.text : "",
      status: String(row.status),
      fields: parseJsonRecord(row.fields),
    })),
    draft: readCheckpointDraft(dataDir),
    featurePlans: Object.values(completed),
    tasks: plan.tasks.map((task) => ({
      id: task.taskId,
      title: task.title,
      level: task.level,
      writeScope: [...task.writeScope],
      featureId: task.featureId,
      band: task.band,
      dependsOn: [...task.dependsOn],
    })),
    traceabilityPassed: plan.traceabilityPassed === true,
    ...ownTestCommand(args.stateDb, args.workspaceDir),
  };

  // Rendered somewhere else first, so an existing file is never overwritten.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-files-"));
  try {
    renderGoldPlanPack(scratch, input);
    const target = planFilesDir(args.workspaceDir);
    const written: string[] = [];
    for (const file of filesUnder(scratch)) {
      const relative = path.relative(scratch, file);
      const destination = path.join(target, relative);
      if (fs.existsSync(destination)) continue;
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(file, destination);
      written.push(relative.split(path.sep).join("/"));
    }
    return written;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
