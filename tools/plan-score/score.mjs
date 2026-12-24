#!/usr/bin/env node
// Scorecard for a finished plan (docs/plans/PRODUCT-PLAN-STAGE.md section 6). Reads only; a report, not a gate.
//
//   node tools/plan-score/score.mjs --plans <.ef-harness/plans folder> --db <state.db> [--json out.json]
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { loadPlan } from "./load.mjs";
import { scorePlan } from "./measures.mjs";

export function render(measures) {
  const out = [];
  for (const m of measures) {
    out.push(`${m.title}: ${m.value === null ? "not checked" : String(m.value)}${m.note ? ` (${m.note})` : ""}`);
    for (const one of m.offenders) out.push(`  - ${one.where}: ${one.text}`);
    if (m.toRead.length > 0) out.push("  to read by a person:", ...m.toRead.map((one) => `  ? ${one.where}: ${one.text}`));
  }
  return `${out.join("\n")}\n`;
}

function main(argv) {
  const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const plans = option("--plans");
  const db = option("--db");
  const json = option("--json");
  if (!plans || !fs.existsSync(plans) || (db && !fs.existsSync(db))) {
    process.stderr.write("Usage: node tools/plan-score/score.mjs --plans <plans folder> --db <state.db> [--json out.json]\n");
    return 2;
  }
  // The report never goes into what it reads.
  if (json && (path.resolve(json).startsWith(`${path.resolve(plans)}${path.sep}`) || (db && path.resolve(json) === path.resolve(db)))) {
    process.stderr.write("--json must not point into the plans folder or at the database.\n");
    return 2;
  }
  const measures = scorePlan(loadPlan(plans, db));
  process.stdout.write(render(measures));
  if (json) fs.writeFileSync(json, `${JSON.stringify(measures, null, 2)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
