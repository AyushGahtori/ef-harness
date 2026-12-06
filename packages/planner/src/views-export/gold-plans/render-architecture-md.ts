import type { AssembledPlan } from "./assemble.js";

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
      "| Column | Type | Nullable |",
      "| --- | --- | --- |",
      ...entity.columns.map((column) => `| ${column.name} | ${column.type} | ${column.nullable ? "yes" : "no"} |`),
      "",
    ]),
    "## API contracts",
    "",
    ...plan.contracts.flatMap((contract) => [
      `### ${contract.id}`,
      "",
      `Producer: ${contract.producer.length > 0 ? contract.producer : "unassigned"}`,
      "",
      `Consumers: ${contract.consumers.length > 0 ? contract.consumers.join(", ") : "none recorded"}`,
      "",
      contract.route.length > 0 ? `Route: \`${contract.route}\`` : "Route: none (not an HTTP endpoint)",
      "",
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
    "| Id | Risk |",
    "| --- | --- |",
    ...plan.risks.map((risk) => `| ${risk.id} | ${risk.text.replaceAll("|", "/")} |`),
    "",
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
