import fs from "node:fs";
import path from "node:path";
import { assembleGoldPlan } from "./assemble.js";
import { renderArchitectureMd } from "./render-architecture-md.js";
import { renderFeatureMd } from "./render-feature-md.js";
import { renderMasterPlanMd } from "./render-master-plan-md.js";
import { renderImplementationTasks } from "./render-implementation-tasks-md.js";
import { renderApiReference, renderDataReference } from "./render-reference-docs.js";
import { narrativeFactsOf } from "./narrative.js";
import { renderTopicDocs } from "./render-topic-docs.js";
import { renderSchemaSql } from "./render-schema-sql.js";
import { hasStateMachineDiagram, stateMachineDiagram } from "./render-state-machine.js";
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
  for (const doc of [...renderApiReference(plan), ...renderDataReference(plan)]) write(path.join(dir, ...doc.path.split("/")), doc.body);
  write(path.join(dir, "schema.sql"), renderSchemaSql(plan.entities));
  const taskDocs = renderImplementationTasks(plan);
  write(path.join(dir, "IMPLEMENTATION_TASKS.md"), taskDocs.index);
  for (const file of taskDocs.files) write(path.join(dir, ...file.path.split("/")), file.body);
  removeStaleTaskFiles(path.join(dir, "tasks"), new Set(taskDocs.files.map((file) => path.basename(file.path))));
  write(path.join(dir, "DECISIONS.md"), renderDecisions(plan.decisions));
  write(path.join(dir, "master-plan.md"), renderMasterPlanMd(plan, input.masterPlan));
  const diagramFiles = new Map(plan.diagrams.map((diagram) => [diagram.slug, diagram.source]));
  write(path.join(diagrams, "context.mmd"), diagramFiles.get("context") ?? "flowchart LR\n  user --> app\n");
  write(path.join(diagrams, "data-flow.mmd"), diagramFiles.get("data-flow") ?? "flowchart LR\n  app --> db\n");
  // No stub: the file exists only when the architect drew one or an entity declares a state machine.
  const machineDiagram = diagramFiles.get("state-machine") ?? (hasStateMachineDiagram(plan) ? stateMachineDiagram(plan) : undefined);
  if (machineDiagram !== undefined) write(path.join(diagrams, "state-machine.mmd"), machineDiagram);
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

/** Deletes only `NNN-<slug>.md` files left in `tasks/` by an earlier render that the current plan no longer has. */
function removeStaleTaskFiles(tasksDir: string, keep: ReadonlySet<string>): void {
  if (!fs.existsSync(tasksDir)) return;
  for (const name of fs.readdirSync(tasksDir)) {
    if (/^\d{3,}-[a-z0-9-]+\.md$/.test(name) && !keep.has(name)) fs.rmSync(path.join(tasksDir, name), { force: true });
  }
}

/** Rows whose answer only repeats the question or the id: the routes, entities and states are in other sections. */
const REPEAT_ONLY_PREFIXES = new Set(["entity", "endpoint", "state", "transition", "screen", "role", "field", "integration"]);
const DECISION_GROUPS: readonly { readonly heading: string; readonly belongs: (id: string) => boolean }[] = [
  { heading: "Product", belongs: (id) => id.startsWith("D-product-") },
  { heading: "This project", belongs: (id) => id.startsWith("D-proj-") },
  { heading: "Platform", belongs: (id) => id.startsWith("D-corpus-") },
  { heading: "Architecture", belongs: (id) => id.startsWith("adr:") },
  { heading: "Other", belongs: (id) => !["D-product-", "D-proj-", "D-corpus-", "adr:"].some((prefix) => id.startsWith(prefix)) },
];

function repeatsItsId(decision: { readonly id: string; readonly title: string; readonly text: string }): boolean {
  const prefix = decision.id.split(".")[0] ?? "";
  if (!decision.id.includes(".") || !REPEAT_ONLY_PREFIXES.has(prefix)) return false;
  const norm = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const answer = norm(decision.text);
  return answer.length === 0 || answer === norm(decision.id.slice(decision.id.indexOf(".") + 1)) || answer === norm(decision.id) || answer === norm(decision.title);
}

/** A dotted criterion such as `product.purpose` reads as words; any other question is kept as written. */
function questionOf(title: string): string {
  const words = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/i.test(title) ? title.replace(/[._]/g, " ") : title;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function renderDecisions(decisions: readonly { readonly id: string; readonly title: string; readonly text: string; readonly basis: string }[]): string {
  const cell = (value: string): string => value.trim().replaceAll("|", "\\|").replace(/\r?\n/g, "<br>");
  const lines = ["# Settled decisions", ""];
  for (const group of DECISION_GROUPS) {
    const rows = decisions.filter((decision) => group.belongs(decision.id) && !repeatsItsId(decision));
    if (rows.length === 0) continue;
    lines.push(`## ${group.heading}`, "", "| Question | Answer | Basis |", "| --- | --- | --- |");
    for (const decision of rows) lines.push(`| ${cell(questionOf(decision.title))} | ${cell(decision.text)} | ${cell(decision.basis)} |`);
    lines.push("");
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
