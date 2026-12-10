#!/usr/bin/env node
// Re-renders the plan documents (ARCHITECTURE.md, schema.sql, DECISIONS.md, tasks, master-plan.md)
// from a COPY of a project's state, with no model call.
//
// Usage: node --import tsx scripts/plan-render-loop.mjs <dbFolder> <featuresFolder> <outDir>
//   dbFolder       folder holding state.db (+ -wal/-shm) and dev-checkpoints/ (a copy, never the live one)
//   featuresFolder folder of feature plan JSON files (the .ef-harness/plans/features copy)
//   outDir         where the rendered pack is written (cleared first)
//
// The input mapping lives in scripts/plan-input.mjs (shared with plan-score.mjs).

import fs from "node:fs";
import path from "node:path";
import { renderGoldPlanPack } from "../packages/planner/src/views-export/gold-plans/index.ts";
import { loadGoldPlanInput } from "./plan-input.mjs";

const [dbArg, featuresArg, outArg] = process.argv.slice(2);
if (!dbArg || !featuresArg || !outArg) {
  console.error("usage: node --import tsx scripts/plan-render-loop.mjs <dbFolder> <featuresFolder> <outDir>");
  process.exit(2);
}

const dbFolder = path.resolve(dbArg);
const featuresFolder = path.resolve(featuresArg);
const outDir = path.resolve(outArg);

// Guard: this script reads project state. Never point it at the live data folder.
if (/EFHarness-dev/i.test(dbFolder)) {
  console.error(`refusing to read the live project folder: ${dbFolder}. Copy it first.`);
  process.exit(2);
}

const loaded = loadGoldPlanInput(dbFolder, featuresFolder);
const input = loaded.input;

// --- render -------------------------------------------------------------------------------------

fs.rmSync(outDir, { recursive: true, force: true });
const written = renderGoldPlanPack(outDir, input);

console.log(`rendered ${written.length} files from ${loaded.nodeCount} nodes, ${loaded.taskCount} tasks, ${input.featurePlans.length} feature plans`);
console.log(`master plan: ${loaded.masterId ?? "none"}`);
for (const file of written) {
  const lines = fs.readFileSync(file, "utf8").split("\n").length;
  console.log(`${String(lines).padStart(6)} lines  ${path.relative(outDir, file).replaceAll("\\", "/")}`);
}
