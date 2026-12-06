import fs from "node:fs";
import path from "node:path";
import { assembleGoldPlan } from "./assemble.js";
import { renderArchitectureMd } from "./render-architecture-md.js";
import { renderImplementationTasks } from "./render-implementation-tasks-md.js";
import { renderSchemaSql } from "./render-schema-sql.js";
import type { GoldPlanInput } from "./types.js";

export function renderGoldPlanPack(dir: string, input: GoldPlanInput): string[] {
  const plan = assembleGoldPlan(input);
  fs.mkdirSync(dir, { recursive: true });
  const diagrams = path.join(dir, "diagrams");
  const features = path.join(dir, "features");
  fs.mkdirSync(diagrams, { recursive: true });
  fs.mkdirSync(features, { recursive: true });
  const written: string[] = [];
  const write = (file: string, body: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, "utf8");
    written.push(file);
  };
  write(path.join(dir, "ARCHITECTURE.md"), scrubInternalTasks(renderArchitectureMd(plan)));
  write(path.join(dir, "schema.sql"), renderSchemaSql(plan.entities));
  write(path.join(dir, "IMPLEMENTATION_TASKS.md"), scrubInternalTasks(renderImplementationTasks(plan)));
  write(path.join(dir, "DECISIONS.md"), renderDecisions(plan.decisions));
  write(path.join(dir, "master-plan.md"), renderMaster(plan));
  const diagramFiles = new Map(plan.diagrams.map((diagram) => [diagram.slug, diagram.source]));
  write(path.join(diagrams, "context.mmd"), diagramFiles.get("context") ?? "flowchart LR\n  user --> app\n");
  write(path.join(diagrams, "data-flow.mmd"), diagramFiles.get("data-flow") ?? "flowchart LR\n  app --> db\n");
  write(path.join(diagrams, "state-machine.mmd"), diagramFiles.get("state-machine") ?? "stateDiagram-v2\n  [*] --> idle\n");
  write(path.join(diagrams, "architecture-overview.mmd"), overview(plan));
  write(path.join(diagrams, "dependency-graph.mmd"), dependency(plan));
  for (const feature of plan.features) {
    write(path.join(features, `${feature.id}.md`), scrubInternalTasks(`# ${feature.id}\n\n${feature.title}\n`));
  }
  for (const raw of input.featurePlans) {
    if (!raw || typeof raw !== "object" || !("featureId" in raw)) continue;
    const featureId = (raw as { featureId?: unknown }).featureId;
    if (typeof featureId !== "string" || !featureId.startsWith("F-")) continue;
    write(path.join(features, `${featureId}.json`), JSON.stringify(raw, null, 2));
  }
  return written;
}

function renderDecisions(decisions: readonly { readonly id: string; readonly title: string; readonly text: string; readonly basis: string }[]): string {
  const lines = ["# Settled decisions", "", "| Criterion | Choice | Basis | Evidence Quote |", "| --- | --- | --- | --- |"];
  for (const decision of decisions) {
    lines.push(`| ${decision.id} | ${decision.title.replaceAll("|", "/")} | ${decision.basis} | ${decision.text.replaceAll("|", "/").slice(0, 180)} |`);
  }
  return lines.join("\n") + "\n";
}

function renderMaster(plan: ReturnType<typeof assembleGoldPlan>): string {
  return [
    "# Master plan",
    "",
    `- Features: ${String(plan.features.length)}`,
    `- Tasks: ${String(plan.tasks.length)}`,
    `- Entities: ${String(plan.entities.length)}`,
    `- Contracts: ${String(plan.contracts.length)}`,
    "",
  ].join("\n");
}

function overview(plan: ReturnType<typeof assembleGoldPlan>): string {
  const lines = ["flowchart LR"];
  for (const feature of plan.features) lines.push(`  ${safe(feature.id)}[${feature.id}]`);
  for (const entity of plan.entities) lines.push(`  ${safe(entity.table)}[(${entity.table})]`);
  for (const contract of plan.contracts) lines.push(`  ${safe(contract.id)}[${contract.id}]`);
  return lines.join("\n") + "\n";
}

function dependency(plan: ReturnType<typeof assembleGoldPlan>): string {
  const lines = ["flowchart LR"];
  for (const task of plan.tasks) {
    lines.push(`  ${safe(task.id)}[${task.id}]`);
    for (const dep of task.dependsOn) lines.push(`  ${safe(dep)} --> ${safe(task.id)}`);
  }
  return lines.join("\n") + "\n";
}

function scrubInternalTasks(body: string): string {
  return body.replaceAll(/Task 048|Task 052|Task 094|Task 099|Task 160|Task 161|test-environments\.md/g, "the target app foundation");
}

function safe(value: string): string {
  return value.replace(/[^A-Za-z0-9_]/g, "_");
}

export type { GoldPlanInput } from "./types.js";
