import { basisWords, decisionWords } from "./decision-words.js";
import fs from "node:fs";
import path from "node:path";
import { PRODUCT_DOC, linkProductDoc, renderProductMd } from "../../product-plan/render.js";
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
  return narrativeFactsOf(assembleGoldPlan(input), input.nodes);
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
  if (input.product) write(path.join(dir, PRODUCT_DOC), renderProductMd(input.product, plan.architect.openQuestions));
  write(path.join(dir, "ARCHITECTURE.md"), renderArchitectureMd(plan));
  for (const doc of renderTopicDocs(plan)) write(path.join(dir, ...doc.path.split("/")), doc.body);
  for (const doc of [...renderApiReference(plan), ...renderDataReference(plan)]) write(path.join(dir, ...doc.path.split("/")), doc.body);
  write(path.join(dir, "schema.sql"), renderSchemaSql(plan.entities));
  const taskDocs = renderImplementationTasks(plan);
  write(path.join(dir, "IMPLEMENTATION_TASKS.md"), taskDocs.index);
  for (const file of taskDocs.files) write(path.join(dir, ...file.path.split("/")), file.body);
  removeStaleTaskFiles(path.join(dir, "tasks"), new Set(taskDocs.files.map((file) => path.basename(file.path))));
  write(path.join(dir, "DECISIONS.md"), renderDecisions(plan.decisions, plan.entities));
  write(path.join(dir, "master-plan.md"), renderMasterPlanMd(plan, input.masterPlan));
  const diagramFiles = new Map(plan.diagrams.map((diagram) => [diagram.slug, diagram.source]));
  write(
    path.join(diagrams, "context.mmd"),
    withDiagramTitle(diagramFiles.get("context") ?? fallbackContext(plan), "System context — actors and external boundaries"),
  );
  write(
    path.join(diagrams, "data-flow.mmd"),
    withDiagramTitle(diagramFiles.get("data-flow") ?? fallbackDataFlow(plan), "Data flow — primary user actions to stores"),
  );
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
  linkProductDoc(dir);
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

function renderDecisions(
  decisions: readonly { readonly id: string; readonly title: string; readonly text: string; readonly basis: string }[],
  tables: ReturnType<typeof assembleGoldPlan>["entities"],
): string {
  const cell = (value: string): string => value.trim().replaceAll("|", "\\|").replace(/\r?\n/g, "<br>");
  const lines = ["# Settled decisions", ""];
  const table = (heading: string, rows: typeof decisions): void => {
    if (rows.length === 0) return;
    lines.push(`## ${heading}`, "", "| Question | Answer | Where it comes from |", "| --- | --- | --- |");
    for (const decision of rows) lines.push(`| ${cell(questionOf(decision.title))} | ${cell(decisionWords(decision, tables))} | ${cell(basisWords(decision.basis))} |`);
    lines.push("");
  };
  // Questions that do not fit this app are not listed. The owner's own answers come first; a design record is its own group.
  const kept = decisions.filter((decision) => decision.text.trim() !== "not_applicable" && !repeatsItsId(decision));
  const owners = kept.filter((decision) => decision.basis === "explicit" || decision.id.startsWith("adr:"));
  for (const group of DECISION_GROUPS) table(group.heading, owners.filter((decision) => group.belongs(decision.id)));
  table("Chosen by EF, because you did not say", DECISION_GROUPS.flatMap((group) => kept.filter((decision) => !owners.includes(decision) && group.belongs(decision.id))));
  return lines.join("\n") + "\n";
}

const MAX_DIAGRAM_LINES = 240;

const DIAGRAM_CLASS_DEFS = [
  "  classDef core fill:#daeae4,stroke:#316d5b,color:#173b30,stroke-width:2px",
  "  classDef contract fill:#e8eef7,stroke:#3b5f8a,color:#1a2d47",
  "  classDef store fill:#fff1ce,stroke:#947333,color:#40300b",
  "  classDef gate fill:#f6e2d3,stroke:#9e5324,color:#47220d,stroke-width:2px",
] as const;

function mermaidLabel(raw: string): string {
  return raw.replace(/"/g, "#quot;").replace(/</g, "#lt;").replace(/>/g, "#gt;").replace(/\r?\n/g, " ").trim();
}

function withDiagramTitle(source: string, title: string): string {
  const trimmed = source.trim();
  if (trimmed.startsWith("---\n") || trimmed.startsWith("---\r\n")) return `${trimmed}\n`;
  return `---\ntitle: ${title}\n---\n${trimmed}\n`;
}

function humanContractLabel(contract: ReturnType<typeof assembleGoldPlan>["contracts"][number]): string {
  if (contract.route && contract.route.trim().length > 0) return mermaidLabel(contract.route);
  const short = contract.id.replace(/^contract:/i, "").replace(/^F-[^:]+:/i, "");
  return mermaidLabel(short || contract.id);
}

function humanFeatureLabel(feature: ReturnType<typeof assembleGoldPlan>["features"][number]): string {
  const title = feature.title.trim();
  if (title.length > 0 && title !== feature.id) return mermaidLabel(title);
  return mermaidLabel(feature.id.replace(/^F-/, ""));
}

function fallbackContext(plan: ReturnType<typeof assembleGoldPlan>): string {
  const lines = ["flowchart LR", '  user(["User"]) -->|uses| app["Application"]'];
  for (const entity of plan.entities.slice(0, 6)) {
    lines.push(`  app -->|persists| ${safe(entity.table)}[("${mermaidLabel(entity.table)}")]`);
  }
  if (plan.entities.length === 0) lines.push('  app -->|persists| store[("Data store")]');
  lines.push(...DIAGRAM_CLASS_DEFS, "  class app core");
  return lines.join("\n") + "\n";
}

function fallbackDataFlow(plan: ReturnType<typeof assembleGoldPlan>): string {
  const lines = ["flowchart LR"];
  const flow = plan.flows[0];
  if (flow && flow.steps.length > 0) {
    lines.push(`  subgraph FLOW["${mermaidLabel(flow.title)}"]`);
    let prev = "";
    for (const [index, step] of flow.steps.slice(0, 8).entries()) {
      const nodeId = `S${String(index + 1)}`;
      lines.push(`    ${nodeId}["${mermaidLabel(step.actor)}: ${mermaidLabel(step.action).slice(0, 60)}"]`);
      if (prev.length > 0) lines.push(`    ${prev} -->|next| ${nodeId}`);
      prev = nodeId;
    }
    lines.push("  end");
    if (flow.failureModes.length > 0 && prev.length > 0) {
      lines.push(`  ERR{"Validation or store failure"}`);
      lines.push(`  ${prev} -.->|error envelope| ERR`);
      lines.push(...DIAGRAM_CLASS_DEFS, "  class ERR gate");
    } else {
      lines.push(...DIAGRAM_CLASS_DEFS);
    }
  } else {
    lines.push('  user(["User"]) -->|request| app["Application"] -->|read/write| store[("Data store")]');
    lines.push(...DIAGRAM_CLASS_DEFS, "  class app core", "  class store store");
  }
  return lines.join("\n") + "\n";
}

function overview(plan: ReturnType<typeof assembleGoldPlan>): string {
  const lines = [
    "---",
    "title: Architecture overview — features, contracts and data stores",
    "---",
    "flowchart LR",
  ];
  const featureNodeIds: string[] = [];
  const entityNodeIds: string[] = [];
  const contractNodeIds: string[] = [];
  if (plan.features.length > 0) {
    lines.push('  subgraph FEAT["Features"]');
    for (const feature of plan.features) {
      const id = safe(feature.id);
      featureNodeIds.push(id);
      lines.push(`    ${id}["${humanFeatureLabel(feature)}"]`);
    }
    lines.push("  end");
  }
  if (plan.entities.length > 0) {
    lines.push('  subgraph DATA["Data stores"]');
    for (const entity of plan.entities) {
      const id = safe(entity.table);
      entityNodeIds.push(id);
      lines.push(`    ${id}[("${mermaidLabel(entity.table)}")]`);
    }
    lines.push("  end");
  }
  if (plan.contracts.length > 0) {
    lines.push('  subgraph CTR["Contracts"]');
    for (const contract of plan.contracts) {
      const id = safe(contract.id);
      contractNodeIds.push(id);
      lines.push(`    ${id}{{"${humanContractLabel(contract)}"}}`);
    }
    lines.push("  end");
  }
  const edges = new Set<string>();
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
  const styles: string[] = [...DIAGRAM_CLASS_DEFS];
  if (featureNodeIds.length > 0) styles.push(`  class ${featureNodeIds.join(",")} core`);
  if (entityNodeIds.length > 0) styles.push(`  class ${entityNodeIds.join(",")} store`);
  if (contractNodeIds.length > 0) styles.push(`  class ${contractNodeIds.join(",")} contract`);
  const edgeBudget = Math.max(0, MAX_DIAGRAM_LINES - lines.length - styles.length);
  lines.push(...[...edges].slice(0, edgeBudget), ...styles);
  return capLines(lines).join("\n") + "\n";
}

function dependency(plan: ReturnType<typeof assembleGoldPlan>): string {
  const lines = [
    "---",
    "title: Build dependency graph by wave",
    "---",
    "flowchart LR",
  ];
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  const node = (id: string): string => `T${safe(id)}`;
  const waves = [...new Set(plan.tasks.map((task) => task.wave))].sort((a, b) => a - b);
  const gateNodeIds: string[] = [];
  const foundationNodeIds: string[] = [];
  for (const wave of waves) {
    const waveLabel = wave === 0 ? "Phase 0 · Foundation" : `Wave ${String(wave)}`;
    lines.push(`  subgraph wave${String(wave)}["${waveLabel}"]`);
    for (const task of plan.tasks.filter((item) => item.wave === wave)) {
      const id = node(task.id);
      if (task.type === "feature_integration" || task.type === "completion") gateNodeIds.push(id);
      else if (task.type === "phase0") foundationNodeIds.push(id);
      lines.push(`    ${id}["${String(task.number ?? 0).padStart(3, "0")} ${mermaidLabel(task.id)}"]`);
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
  const styles: string[] = [...DIAGRAM_CLASS_DEFS];
  if (gateNodeIds.length > 0) styles.push(`  class ${gateNodeIds.join(",")} gate`);
  if (foundationNodeIds.length > 0) styles.push(`  class ${foundationNodeIds.join(",")} core`);
  // Cross-feature edges are the point of the graph, so they are kept first when space runs out.
  const edgeBudget = Math.max(0, MAX_DIAGRAM_LINES - lines.length - styles.length);
  lines.push(...[...cross, ...within].slice(0, edgeBudget), ...styles);
  return capLines(lines).join("\n") + "\n";
}

function capLines(lines: string[]): string[] {
  return lines.length <= MAX_DIAGRAM_LINES ? lines : lines.slice(0, MAX_DIAGRAM_LINES);
}

function safe(value: string): string {
  return value.replace(/[^A-Za-z0-9_]/g, "_");
}

export type { GoldPlanInput } from "./types.js";
