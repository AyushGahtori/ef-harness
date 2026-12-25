// The structured plan of a saved project, as the planner had it: what assembleGoldPlan reads. The database is copied to
// a temporary folder first, so that nothing beside the original is written.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** { input, product } from a project's state.db and its checkpoint beside it. Null when either has no plan. */
export function planInputOfDb(file) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ef-consistency-"));
  let db;
  try {
    for (const suffix of ["", "-wal"]) if (fs.existsSync(file + suffix)) fs.copyFileSync(file + suffix, path.join(scratch, `state.db${suffix}`));
    db = new DatabaseSync(path.join(scratch, "state.db"));
    const meta = Object.fromEntries(db.prepare("SELECT key, value FROM meta").all().map((row) => [row.key, row.value]));
    const nodes = db
      .prepare("SELECT id, kind, title, text, fields, status FROM nodes WHERE status IN ('draft', 'active') ORDER BY id")
      .all()
      .map((row) => ({ ...row, text: row.text ?? "", fields: parse(row.fields) ?? {} }));
    const checkpoint = parse(readIf(path.join(path.dirname(file), "dev-checkpoints", "WI-PROJECT.json")));
    const planId = parse(meta.pipeline_plan_snapshot)?.planId;
    const plans = nodes.filter((node) => node.kind === "plan" && node.id.startsWith("mp_"));
    const masterPlan = parse((plans.find((node) => node.id === planId) ?? plans.at(-1))?.text);
    const featurePlans = savedFeatures(path.join(path.dirname(file), "dev-checkpoints", "WI-PROJECT", "planning"), checkpoint);
    if (featurePlans.length === 0) return null;
    const draft = parse(checkpoint?.stages?.architecture?.accepted?.synthesis?.lastDraftRaw ?? "");
    const product = parse(meta.product_plan);
    return {
      nodes,
      draft,
      featurePlans,
      tasks: [],
      ...(masterPlan ? { masterPlan } : {}),
      ...(product ? { product } : {}),
    };
  } finally {
    db?.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** The saved plan of each feature: one file each beside the checkpoint, or inside it in an older run. */
function savedFeatures(dir, checkpoint) {
  const inside = Object.values(checkpoint?.stages?.planning?.completedFeatures ?? {});
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => parse(readIf(path.join(dir, name)))) : [];
  return [...inside, ...files].map((item) => item?.featurePlan ?? item?.feature?.featurePlan).filter(Boolean);
}

function readIf(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}
