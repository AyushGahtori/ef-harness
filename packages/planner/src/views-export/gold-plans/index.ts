import fs from "node:fs";
import path from "node:path";
import { assembleGoldPlan } from "./assemble.js";
import { renderArchitectureMd } from "./render-architecture-md.js";
import { renderFeatureMd } from "./render-feature-md.js";
import { renderMasterPlanMd } from "./render-master-plan-md.js";
import { renderImplementationTasks } from "./render-implementation-tasks-md.js";
import { narrativeFactsOf } from "./narrative.js";
import { renderTopicDocs } from "./render-topic-docs.js";
import { renderSchemaSql } from "./render-schema-sql.js";
import type { GoldPlanInput } from "./types.js";
import type { NarrativeFacts } from "../../system-arch/narrative-writer.js";
import type { AuthorWorld } from "../../task-author/context-packet.js";
import type { TaskDetail } from "../../task-author/schema.js";

/** The author's `task-detail@1` for every task of the plan, keyed by task id (stored or derived offline). */
export function authorPlanDetails(input: GoldPlanInput): Map<string, TaskDetail> {
  const out = new Map<string, TaskDetail>();
  for (const task of assembleGoldPlan(input).tasks) if (task.detail !== undefined) out.set(task.id, task.detail);
  return out;
}

/** The facts the task author may cite for this plan, in the same shape the renderer's deterministic author uses. */
export function planAuthorWorld(input: GoldPlanInput): AuthorWorld {
  return assembleGoldPlan(input).world;
}

/** The facts the narrative writer may state for this plan, and the ids a paragraph may cite. */
export function planNarrativeFacts(input: GoldPlanInput): NarrativeFacts {
  return narrativeFactsOf(assembleGoldPlan(input), input.nodes.map((node) => node.id));
}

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
  write(path.join(dir, "ARCHITECTURE.md"), renderArchitectureMd(plan));
  for (const doc of renderTopicDocs(plan)) write(path.join(dir, ...doc.path.split("/")), doc.body);
  write(path.join(dir, "schema.sql"), renderSchemaSql(plan.entities));
  write(path.join(dir, "IMPLEMENTATION_TASKS.md"), renderImplementationTasks(plan));
  write(path.join(dir, "DECISIONS.md"), renderDecisions(plan.decisions));
  write(path.join(dir, "master-plan.md"), renderMasterPlanMd(plan, input.masterPlan));
  const diagramFiles = new Map(plan.diagrams.map((diagram) => [diagram.slug, diagram.source]));
  write(path.join(diagrams, "context.mmd"), diagramFiles.get("context") ?? "flowchart LR\n  user --> app\n");
  write(path.join(diagrams, "data-flow.mmd"), diagramFiles.get("data-flow") ?? "flowchart LR\n  app --> db\n");
  write(path.join(diagrams, "state-machine.mmd"), diagramFiles.get("state-machine") ?? "stateDiagram-v2\n  [*] --> idle\n");
  write(path.join(diagrams, "architecture-overview.mmd"), overview(plan));
  write(path.join(diagrams, "dependency-graph.mmd"), dependency(plan));
  for (const feature of plan.features) {
    write(path.join(features, `${feature.id}.md`), renderFeatureMd(plan, feature));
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

const MAX_DIAGRAM_LINES = 240;

function overview(plan: ReturnType<typeof assembleGoldPlan>): string {
  const lines = ["flowchart LR"];
  const nodes: string[] = [];
  const edges = new Set<string>();
  for (const feature of plan.features) nodes.push(`  ${safe(feature.id)}["${feature.id}"]`);
  for (const entity of plan.entities) nodes.push(`  ${safe(entity.table)}[("${entity.table}")]`);
  for (const contract of plan.contracts) nodes.push(`  ${safe(contract.id)}{{"${contract.id}"}}`);
  const featureIds = new Set(plan.features.map((feature) => feature.id));
  for (const contract of plan.contracts) {
    if (featureIds.has(contract.producer)) edges.add(`  ${safe(contract.producer)} -->|produces| ${safe(contract.id)}`);
    for (const consumer of contract.consumers) {
      if (featureIds.has(consumer)) edges.add(`  ${safe(contract.id)} -->|consumed by| ${safe(consumer)}`);
    }
  }
  for (const entity of plan.entities) {
    if (featureIds.has(entity.owner)) edges.add(`  ${safe(entity.owner)} -->|owns| ${safe(entity.table)}`);
  }
  lines.push(...nodes, ...edges);
  return capLines(lines).join("\n") + "\n";
}

function dependency(plan: ReturnType<typeof assembleGoldPlan>): string {
  const lines = ["flowchart LR"];
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  const node = (id: string): string => `T${safe(id)}`;
  const waves = [...new Set(plan.tasks.map((task) => task.wave))].sort((a, b) => a - b);
  for (const wave of waves) {
    lines.push(`  subgraph wave${String(wave)}["Wave ${String(wave)}"]`);
    for (const task of plan.tasks.filter((item) => item.wave === wave)) {
      lines.push(`    ${node(task.id)}["${String(task.number ?? 0).padStart(3, "0")} ${task.id}"]`);
    }
    lines.push("  end");
  }
  const cross: string[] = [];
  const within: string[] = [];
  for (const task of plan.tasks) {
    for (const dep of task.dependsOn) {
      const parent = byId.get(dep);
      if (!parent) continue;
      (parent.featureId === task.featureId ? within : cross).push(`  ${node(dep)} --> ${node(task.id)}`);
    }
  }
  // Cross-feature edges are the point of the graph, so they are kept first when space runs out.
  lines.push(...cross, ...within);
  return capLines(lines).join("\n") + "\n";
}

function capLines(lines: string[]): string[] {
  return lines.length <= MAX_DIAGRAM_LINES ? lines : lines.slice(0, MAX_DIAGRAM_LINES);
}

function safe(value: string): string {
  return value.replace(/[^A-Za-z0-9_]/g, "_");
}

export type { GoldPlanInput } from "./types.js";
