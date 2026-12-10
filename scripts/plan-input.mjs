// Shared loader for the plan scripts (plan-render-loop.mjs and plan-score.mjs): reads a COPY of a project's
// state and builds the GoldPlanInput the same way apps/daemon/src/pipeline/planning-plan-views.ts does.
// The readers mirror planning-stage-support.ts (readCheckpointDraft, readFeaturePlanFiles, parseJsonRecord).

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deserializeMasterPlan } from "../packages/planner/src/master-plan/state-db.ts";

export function parseJsonRecord(value) {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value;
  if (typeof value !== "string" || value.length === 0) return {};
  try {
    const parsed = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function readCheckpointDraft(projectDataDir) {
  const file = path.join(projectDataDir, "dev-checkpoints", "WI-PROJECT.json");
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const raw = parsed?.stages?.architecture?.accepted?.synthesis?.lastDraftRaw;
    if (typeof raw !== "string" || raw.length === 0) return null;
    return JSON.parse(raw);
  } catch (error) {
    console.warn(`readCheckpointDraft failed: ${error?.message ?? error}`);
    return null;
  }
}

export function readFeaturePlanFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const plans = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      plans.push(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
    } catch (error) {
      console.warn(`skipping ${name}: ${error?.message ?? error}`);
    }
  }
  return plans;
}

export function asStrings(value) {
  if (Array.isArray(value)) return value.filter((item) => typeof item === "string");
  if (typeof value === "string" && value.length > 0) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.filter((item) => typeof item === "string");
    } catch {
      // not a JSON array
    }
  }
  return [];
}

/**
 * Opens dbFolder/state.db read-only and returns the GoldPlanInput plus the counts the callers print.
 * Throws when state.db is missing or has no nodes/edges tables; callers turn that into a "cannot verify".
 */
export function loadGoldPlanInput(dbFolder, featuresFolder) {
  const db = new DatabaseSync(path.join(dbFolder, "state.db"), { readOnly: true });
  try {
    const nodeRows = db
      .prepare(
        `SELECT id, kind, version, content_hash, title, text, fields, status, feature, basis, owner_role, created_rev, updated_rev
           FROM nodes WHERE status IN ('draft', 'active') ORDER BY id`,
      )
      .all();

    const nodes = nodeRows.map((row) => ({
      id: String(row.id),
      kind: String(row.kind),
      title: String(row.title),
      text: typeof row.text === "string" ? row.text : "",
      status: String(row.status),
      fields: parseJsonRecord(row.fields),
    }));

    // Master plan: the newest plan node whose fields say record "master_plan".
    const planRows = db
      .prepare(`SELECT id, text, fields FROM nodes WHERE kind = 'plan' AND status IN ('draft', 'active') ORDER BY updated_rev DESC`)
      .all();
    const masterRow = planRows.find((row) => parseJsonRecord(row.fields).record === "master_plan");
    const masterPlan = masterRow ? deserializeMasterPlan(String(masterRow.text)) : undefined;

    // Tasks: task nodes, dependencies from active depends_on edges (as knowledge-adapter.ts reads them).
    const edgeRows = db
      .prepare(`SELECT src, type, dst FROM edges WHERE type IN ('depends_on', 'belongs_to') AND valid_to_rev IS NULL ORDER BY src, dst`)
      .all();
    const dependsOn = new Map();
    const belongsTo = new Map();
    for (const edge of edgeRows) {
      const src = String(edge.src);
      if (edge.type === "depends_on") {
        if (!dependsOn.has(src)) dependsOn.set(src, []);
        dependsOn.get(src).push(String(edge.dst));
      } else if (!belongsTo.has(src)) {
        belongsTo.set(src, String(edge.dst));
      }
    }

    const tasks = nodes
      .filter((node) => node.kind === "task")
      .map((node) => {
        const fields = node.fields;
        const level = typeof fields.level === "string" ? fields.level : typeof fields.balanced_level === "string" ? fields.balanced_level : "";
        const featureId = typeof fields.feature === "string" && fields.feature.length > 0 ? fields.feature : (belongsTo.get(node.id) ?? "");
        return {
          id: node.id,
          title: node.title,
          level,
          writeScope: asStrings(fields.write_scope),
          featureId,
          band: typeof fields.band === "string" ? fields.band : "",
          dependsOn: dependsOn.get(node.id) ?? [],
        };
      });

    const input = {
      nodes,
      draft: readCheckpointDraft(dbFolder),
      featurePlans: readFeaturePlanFiles(featuresFolder),
      tasks,
      ...(masterPlan ? { masterPlan } : {}),
    };
    return { input, masterId: masterRow ? String(masterRow.id) : null, nodeCount: nodes.length, taskCount: tasks.length };
  } finally {
    db.close();
  }
}
