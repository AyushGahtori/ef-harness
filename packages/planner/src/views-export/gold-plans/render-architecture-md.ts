import type { AssembledPlan } from "./assemble.js";
import { renderNarrativeSections } from "./render-topic-docs.js";

export function renderArchitectureMd(plan: AssembledPlan): string {
  const lines = [
    "# System architecture",
    "",
    "## Project overview",
    "",
    overviewParagraph(plan),
    "",
    "Related files: [schema.sql](schema.sql), [IMPLEMENTATION_TASKS.md](IMPLEMENTATION_TASKS.md), [DECISIONS.md](DECISIONS.md), [master-plan.md](master-plan.md).",
    "",
    ...renderNarrativeSections(plan),
    "## Pinned tech stack",
    "",
    "| Technology | Version | Boundary |",
    "| --- | --- | --- |",
    ...plan.stack.map((item) => `| ${item.name} | ${item.version} | ${item.boundary} |`),
    "",
    "## Repository topology",
    "",
    ...plan.topology.map((dir) => `- \`${dir}\``),
    "",
    "## Shared conventions",
    "",
    ...plan.conventions.map((item) => `- ${item}`),
    "",
    plan.errorEnvelope.length > 0 ? "```ts\n" + plan.errorEnvelope + "\n```" : "",
    "",
    "## Database schema",
    "",
    "Executable DDL: [schema.sql](schema.sql).",
    "",
    ...plan.entities.flatMap((entity) => [
      `### ${entity.id} (${entity.table})`,
      "",
      `Owner: ${entity.owner}`,
      "",
      ...(entity.appendOnly === true ? ["Append-only: rows are never updated or deleted.", ""] : []),
      ...(entity.columns.some(hasColumnDetail)
        ? [
            "| Column | Type | Nullable | Constraints |",
            "| --- | --- | --- | --- |",
            ...entity.columns.map(
              (column) => `| ${column.name} | ${column.type} | ${column.nullable ? "yes" : "no"} | ${columnConstraints(column)} |`,
            ),
          ]
        : [
            "| Column | Type | Nullable |",
            "| --- | --- | --- |",
            ...entity.columns.map((column) => `| ${column.name} | ${column.type} | ${column.nullable ? "yes" : "no"} |`),
          ]),
      "",
      ...(entity.indexes !== undefined && entity.indexes.length > 0
        ? [`Indexes: ${entity.indexes.map((index) => `${index.unique === true ? "unique " : ""}(${index.columns.join(", ")})`).join("; ")}`, ""]
        : []),
      ...(entity.uniqueTogether !== undefined && entity.uniqueTogether.length > 0
        ? [`Unique together: ${entity.uniqueTogether.map((cols) => `(${cols.join(", ")})`).join("; ")}`, ""]
        : []),
    ]),
    ...stateMachineSection(plan),
    "## API contracts",
    "",
    ...plan.contracts.flatMap((contract) => [
      `### ${contract.id}`,
      "",
      `Producer: ${contract.producer.length > 0 ? contract.producer : "unassigned"}`,
      "",
      `Consumers: ${contract.consumers.length > 0 ? contract.consumers.join(", ") : "none recorded"}`,
      "",
      contract.route.length > 0
        ? `Route: \`${contract.method === undefined ? "" : `${contract.method} `}${contract.route}\``
        : "Route: none (not an HTTP endpoint)",
      "",
      ...(contract.requestType !== undefined ? ["Request:", "", "```ts", contract.requestType, "```", ""] : []),
      ...(contract.responseType !== undefined ? ["Response:", "", "```ts", contract.responseType, "```", ""] : []),
      ...(contract.statuses !== undefined && contract.statuses.length > 0
        ? [
            "| Status | Error code | When |",
            "| --- | --- | --- |",
            ...contract.statuses.map((status) => `| ${String(status.code)} | ${status.errorCode ?? ""} | ${status.when.replaceAll("|", "/")} |`),
            "",
          ]
        : []),
      "```ts",
      contract.schema,
      "```",
      "",
    ]),
    "## Environment variables",
    "",
    "| Variable | Required | Description |",
    "| --- | --- | --- |",
    ...plan.env.map((item) => `| ${item.name} | ${item.required ? "yes" : "no"} | ${item.description} |`),
    "",
    "## Architecture decision records",
    "",
    ...plan.adrs.map((adr) => `### ${adr.id} ${adr.title}\n\n${adr.choice}\n`),
    "## Production risks",
    "",
    ...riskTable(plan),
    "",
    ...flowsSection(plan),
    "## Diagrams",
    "",
    "- [context](diagrams/context.mmd)",
    "- [data-flow](diagrams/data-flow.mmd)",
    "- [state-machine](diagrams/state-machine.mmd)",
    "- [architecture-overview](diagrams/architecture-overview.mmd)",
    "- [dependency-graph](diagrams/dependency-graph.mmd)",
    "",
  ];
  return lines.filter((line) => line !== undefined).join("\n");
}

function decisionText(plan: AssembledPlan, pattern: RegExp): string {
  const found = plan.decisions.find((decision) => pattern.test(decision.id) || pattern.test(decision.title));
  return found ? (found.text.trim().length > 0 ? found.text.trim() : found.title.trim()) : "";
}

/** Built from the product purpose and audience decisions; says so plainly when they are missing. */
function overviewParagraph(plan: AssembledPlan): string {
  const purpose = decisionText(plan, /product[._-]?purpose|purpose/i);
  const audience = decisionText(plan, /audience|target[._-]?user|persona/i);
  const features = plan.features.length > 0 ? `${String(plan.features.length)} features: ${plan.features.map((f) => f.title).join(", ")}.` : "";
  const parts = [
    purpose.length > 0 ? `Purpose: ${purpose.replace(/\s+/g, " ")}` : "",
    audience.length > 0 ? `Audience: ${audience.replace(/\s+/g, " ")}` : "",
    features,
  ].filter((part) => part.length > 0);
  return parts.length > 0
    ? parts.join("\n\n")
    : "No product-purpose or audience decision was recorded, so this overview cannot say what the product is for.";
}


function hasColumnDetail(column: AssembledPlan["entities"][number]["columns"][number]): boolean {
  return column.unique === true || column.default !== undefined || column.enum !== undefined || column.references !== undefined;
}

function columnConstraints(column: AssembledPlan["entities"][number]["columns"][number]): string {
  const parts: string[] = [];
  if (column.unique === true) parts.push("unique");
  if (column.default !== undefined) parts.push(`default ${column.default}`);
  if (column.enum !== undefined) parts.push(`one of ${column.enum.join(", ")}`);
  if (column.references !== undefined) {
    parts.push(`references ${column.references.table}(${column.references.column})${column.references.onDelete === undefined ? "" : ` on delete ${column.references.onDelete}`}`);
  }
  return parts.join("; ").replaceAll("|", "/");
}

function riskTable(plan: AssembledPlan): string[] {
  const rich = plan.risks.some((risk) => risk.mitigation !== undefined || risk.impact !== undefined || risk.ownerFeature !== undefined);
  const cell = (value: string | undefined): string => (value ?? "").replaceAll("|", "/");
  if (!rich) {
    return ["| Id | Risk |", "| --- | --- |", ...plan.risks.map((risk) => `| ${risk.id} | ${cell(risk.text)} |`)];
  }
  return [
    "| Id | Risk | Impact | Mitigation | Owner |",
    "| --- | --- | --- | --- | --- |",
    ...plan.risks.map(
      (risk) => `| ${risk.id} | ${cell(risk.text)} | ${cell(risk.impact)} | ${cell(risk.mitigation)} | ${cell(risk.ownerFeature)} |`,
    ),
  ];
}

/** One Mermaid `stateDiagram-v2` per entity that declares a state machine; empty when none do. */
function stateMachineSection(plan: AssembledPlan): string[] {
  const machines = plan.entities.filter((entity) => entity.stateMachine !== undefined);
  if (machines.length === 0) return [];
  const id = (state: string): string => state.replace(/[^A-Za-z0-9_]/g, "_");
  return [
    "## State machines",
    "",
    ...machines.flatMap((entity) => {
      const machine = entity.stateMachine as NonNullable<typeof entity.stateMachine>;
      return [
        `### ${entity.table}.${machine.column}`,
        "",
        "```mermaid",
        "stateDiagram-v2",
        `  [*] --> ${id(machine.states[0] ?? "start")}`,
        ...machine.transitions.map(
          (t) => `  ${id(t.from)} --> ${id(t.to)}: ${t.trigger.replace(/[:\n]/g, " ")}${t.guard === undefined ? "" : ` [${t.guard.replace(/[:\n\]]/g, " ")}]`}`,
        ),
        "```",
        "",
      ];
    }),
  ];
}

function flowsSection(plan: AssembledPlan): string[] {
  if (plan.flows.length === 0) return [];
  return [
    "## User flows",
    "",
    ...plan.flows.flatMap((flow) => [
      `### ${flow.id} ${flow.title}`,
      "",
      ...flow.steps.map(
        (step, index) =>
          `${String(index + 1)}. ${step.actor}: ${step.action}${step.contract === undefined ? "" : ` (contract ${step.contract})`}${step.entity === undefined ? "" : ` (entity ${step.entity})`}`,
      ),
      ...(flow.failureModes.length > 0 ? ["", "Failure modes:", ...flow.failureModes.map((mode) => `- ${mode}`)] : []),
      "",
    ]),
  ];
}
