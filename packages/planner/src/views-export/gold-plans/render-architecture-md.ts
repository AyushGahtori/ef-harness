import { signInRule } from "./route-use.js";
import type { AssembledPlan } from "./assemble.js";
import { findAudienceDecision, findPurposeDecision } from "../../system-arch/product-decisions.js";
import type { NarrativeSectionDoc } from "../../system-arch/narrative-writer.js";
import { topicDocPath, topicSections } from "./render-topic-docs.js";
import { proseText } from "./prose-text.js";

/**
 * Data for the sections the architect's new keys fill (WP14). A section prints only when its data
 * exists, so a plan without the data gets no empty heading.
 */
export interface ArchitectureSectionData {
  readonly problem?: string;
  readonly users?: string;
  readonly nonGoals?: readonly string[];
  readonly qualityTargets?: readonly { readonly name: string; readonly value: string; readonly provedBy: string }[];
  readonly screens?: readonly { readonly route: string; readonly purpose: string; readonly states: readonly string[]; readonly calls: readonly string[]; readonly owner: string }[];
  readonly operations?: { readonly environments?: readonly string[]; readonly deploy?: string; readonly logging?: string; readonly backup?: string; readonly rollback?: string };
  readonly openQuestions?: readonly { readonly question: string; readonly default: string }[];
}

/** Every narrative citation printed in the body; they are listed once under ## Sources. */
type Cited = Set<string>;

/** The WP14 content the plan carries; a list the architect left out is empty, so its section says "Not decided yet". */
export function architectureSectionData(plan: AssembledPlan): ArchitectureSectionData {
  const keys = plan.architect;
  return {
    ...(keys.product !== undefined
      ? { problem: keys.product.problem, users: keys.product.users, nonGoals: keys.product.nonGoals }
      : {}),
    qualityTargets: keys.qualityTargets.map((target) => ({ name: target.name, value: target.value, provedBy: target.provedBy })),
    screens: keys.screens,
    ...(keys.operations !== undefined ? { operations: keys.operations } : {}),
    openQuestions: keys.openQuestions,
  };
}

/** A table and a picture of how people get from page to page. */
function navSection(plan: AssembledPlan): string[] {
  const nav = plan.nav;
  if (!nav || nav.pages.length < 2) return [];
  const id = (route: string): string => `p${String(nav.pages.findIndex((page) => page.route === route))}`;
  const cell = (values: readonly string[], empty: string): string => (values.length === 0 ? empty : values.join("; ")).replace(/\|/g, "/");
  return [
    "## How people get around",
    "",
    ...nav.starts,
    "",
    "| Page | For | Reached from | Leads to |",
    "| --- | --- | --- | --- |",
    ...nav.pages.map((page) => `| \`${page.route}\` | ${page.signedIn ? "signed in" : "anyone"} | ${cell(page.from, "nothing")} | ${cell(page.leads.map((route) => `\`${route}\``), "-")} |`),
    "",
    "```mermaid",
    "flowchart LR",
    ...nav.pages.map((page) => `  ${id(page.route)}["${page.route.replace(/["\[\]{}]/g, "")}"]`),
    ...nav.pages.flatMap((page) => page.leads.map((to) => `  ${id(page.route)} --> ${id(to)}`)),
    "```",
    "",
  ];
}

export function renderArchitectureMd(plan: AssembledPlan, data: ArchitectureSectionData = architectureSectionData(plan)): string {
  const cited: Cited = new Set();
  // The data and API narrative stay in their topic files; ARCHITECTURE.md states them as tables instead.
  const printable = topicSections(plan).filter((section) => section.kind !== "data" && section.kind !== "api");
  const ofKind = (kind: NarrativeSectionDoc["kind"]): NarrativeSectionDoc[] => printable.filter((section) => section.kind === kind);
  const lines = [
    "# System architecture",
    "",
    ...overviewSection(plan, data, ofKind("overview"), cited),
    // The short opening sections come first so the first 40 lines hold what it is, the users, what is out of
    // scope and the journeys (scorecard check 1). Journeys keep their place after them.
    ...notInScopeSection(data.nonGoals),
    ...qualityTargetsSection(data.qualityTargets),
    ...journeysSection(plan, [...ofKind("flow"), ...ofKind("payments")], cited),
    ...systemPictureSection(),
    ...screensSection(data.screens),
    ...apiSection(plan),
    ...dataSection(plan),
    ...securitySection(ofKind("auth"), cited),
    ...operationsSection(data.operations),
    ...risksSection(plan),
    ...openQuestionsSection(data.openQuestions),
    ...stackSection(plan),
    ...(plan.blocks?.length ? ["## Shared building blocks", "", ...plan.blocks.map((item) => `- ${item}`), ""] : []),
    ...navSection(plan),
    ...(plan.sides?.length ? ["## Browser and server", "", ...plan.sides.map((item) => `- ${item}`), ""] : []),
    ...environmentSection(plan),
    ...featuresSection(plan),
    ...sourcesSection(cited),
  ];
  return lines.filter((line) => line !== undefined).join("\n");
}

export { proseText } from "./prose-text.js";

/** Paragraph text without citations; the ids go into `cited`. */
function paragraphLines(section: NarrativeSectionDoc, cited: Cited): string[] {
  return section.paragraphs.flatMap((paragraph) => {
    for (const id of paragraph.cites) cited.add(id);
    return [proseText(paragraph.text), ""];
  });
}

/** Only sections that have a topic file are printed, so every link here resolves. */
function topicLink(section: NarrativeSectionDoc): string[] {
  return [`Full topic file: [${topicDocPath(section)}](${topicDocPath(section)})`, ""];
}

function overviewSection(plan: AssembledPlan, data: ArchitectureSectionData, sections: NarrativeSectionDoc[], cited: Cited): string[] {
  return [
    "## Overview",
    "",
    overviewParagraph(plan, data),
    "",
    "Related files: [schema.sql](schema.sql), [IMPLEMENTATION_TASKS.md](IMPLEMENTATION_TASKS.md) with one file per task in [tasks/](tasks/), [DECISIONS.md](DECISIONS.md), [master-plan.md](master-plan.md).",
    "",
    ...sections.flatMap((section) => [...paragraphLines(section, cited), ...topicLink(section)]),
  ];
}

/** One block per flow: its narrative, its numbered steps and its failure modes. */
function journeysSection(plan: AssembledPlan, sections: NarrativeSectionDoc[], cited: Cited): string[] {
  const flowSections = sections.filter((section) => section.kind === "flow");
  const payments = sections.filter((section) => section.kind === "payments");
  const matched = new Set<NarrativeSectionDoc>();
  const lines: string[] = [];
  for (const flow of plan.flows) {
    // The numbered steps and failure modes below say what the narrative says, so only its topic link is kept here.
    const prose = flowSections.filter((section) => section.paragraphs.some((paragraph) => paragraph.cites.includes(flow.id)));
    for (const section of prose) {
      matched.add(section);
      for (const paragraph of section.paragraphs) for (const id of paragraph.cites) cited.add(id);
    }
    lines.push(`### ${flow.title}`, "", ...prose.flatMap((section) => topicLink(section)));
    lines.push(...flow.steps.map((step, index) => `${String(index + 1)}. ${step.actor}: ${step.action}`), "");
    if (flow.failureModes.length > 0) lines.push("Failure modes:", ...flow.failureModes.map((mode) => `- ${mode}`), "");
  }
  for (const section of [...flowSections.filter((item) => !matched.has(item)), ...payments]) {
    lines.push(`### ${section.title}`, "", ...paragraphLines(section, cited), ...topicLink(section));
  }
  return lines.length === 0 ? [] : ["## Journeys", "", ...lines];
}

/** A section the architect did not fill (WP14): its heading stays, with the same pointer in every case. */
function notDecidedSection(heading: string): string[] {
  return [`## ${heading}`, "", "Not decided yet — see open questions.", ""];
}

function notInScopeSection(nonGoals: readonly string[] | undefined): string[] {
  if (nonGoals === undefined || nonGoals.length === 0) {
    return ["## Not in scope", "", "Not in scope: not decided yet — see open questions.", ""];
  }
  return ["## Not in scope", "", ...nonGoals.map((item) => `- ${item}`), ""];
}

function qualityTargetsSection(targets: ArchitectureSectionData["qualityTargets"]): string[] {
  if (targets === undefined || targets.length === 0) return notDecidedSection("Quality targets");
  const cell = (value: string): string => value.replaceAll("|", "/");
  return [
    "## Quality targets",
    "",
    "| Target | Value | Proved by |",
    "| --- | --- | --- |",
    ...targets.map((target) => `| ${cell(target.name)} | ${cell(target.value)} | ${cell(target.provedBy)} |`),
    "",
  ];
}

function systemPictureSection(): string[] {
  return [
    "## System picture",
    "",
    "- [context](diagrams/context.mmd)",
    "- [data-flow](diagrams/data-flow.mmd)",
    "- [architecture-overview](diagrams/architecture-overview.mmd)",
    "- [dependency-graph](diagrams/dependency-graph.mmd)",
    "",
  ];
}

function screensSection(screens: ArchitectureSectionData["screens"]): string[] {
  if (screens === undefined || screens.length === 0) return notDecidedSection("Screens");
  const cell = (value: string): string => value.replaceAll("|", "/");
  return [
    "## Screens",
    "",
    "| Route | Purpose | States | Calls | Owner |",
    "| --- | --- | --- | --- | --- |",
    ...screens.map((screen) => `| ${cell(screen.route)} | ${cell(screen.purpose)} | ${cell(screen.states.join(", "))} | ${cell(screen.calls.join(", "))} | ${cell(screen.owner)} |`),
    "",
  ];
}

function callers(contract: AssembledPlan["contracts"][number]): string {
  if (contract.calledBy !== undefined) return contract.calledBy.join(", ") || "no page of this plan";
  return contract.consumers.join(", ") || "none named";
}

/** Method, route, caller and sign-in rule first; the full request and response details follow. */
function apiSection(plan: AssembledPlan): string[] {
  if (plan.contracts.length === 0) return [];
  const cell = (value: string): string => value.replaceAll("|", "/");
  const seen = new Set<string>();
  const rows: string[] = [];
  for (const contract of plan.contracts) {
    if (contract.route.length === 0) continue;
    const key = `${contract.method ?? ""} ${contract.route}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(
      `| ${contract.method ?? "-"} | ${cell(contract.route)} | ${cell(callers(contract))} | ${cell(signInRule(contract))} |`,
    );
  }
  return [
    "## API",
    "",
    "| Method | Route | Called by | Sign-in |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    "Per-contract details (producer, callers, request and response types, statuses, schema): [docs/api.md](docs/api.md).",
    "",
  ];
}

/** Owners and their tables; the columns, indexes and state machines are in docs/data-model.md. */
function dataSection(plan: AssembledPlan): string[] {
  if (plan.entities.length === 0) return [];
  const byOwner = new Map<string, AssembledPlan["entities"]>();
  for (const entity of plan.entities) {
    const owner = entity.owner.length > 0 ? entity.owner : "unassigned";
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), entity]);
  }
  const cell = (value: string): string => value.replaceAll("|", "/");
  const machines = plan.entities.filter((entity) => entity.stateMachine !== undefined);
  return [
    "## Data",
    "",
    "Executable DDL: [schema.sql](schema.sql). Per-entity columns, indexes and state machines: [docs/data-model.md](docs/data-model.md).",
    "",
    "| Owner | Tables |",
    "| --- | --- |",
    ...[...byOwner].map(
      ([owner, entities]) => `| ${cell(owner)} | ${entities.map((entity) => `${entity.table} (${String(entity.columns.length)} columns)`).join(", ")} |`,
    ),
    "",
    ...(machines.length > 0
      ? [`State machines (${String(machines.length)}): ${machines.map((entity) => `${entity.table}.${entity.stateMachine?.column ?? ""}`).join(", ")}.`, ""]
      : []),
  ];
}

function securitySection(sections: NarrativeSectionDoc[], cited: Cited): string[] {
  if (sections.length === 0) return [];
  return ["## Security", "", ...sections.flatMap((section) => [...paragraphLines(section, cited), ...topicLink(section)])];
}

function operationsSection(operations: ArchitectureSectionData["operations"]): string[] {
  if (operations === undefined) return notDecidedSection("Operations");
  const rows: string[] = [];
  if (operations.environments !== undefined && operations.environments.length > 0) rows.push(`- Environments: ${operations.environments.join(", ")}`);
  if (operations.deploy !== undefined) rows.push(`- Deploy: ${operations.deploy}`);
  if (operations.logging !== undefined) rows.push(`- Logging: ${operations.logging}`);
  if (operations.backup !== undefined) rows.push(`- Backup: ${operations.backup}`);
  if (operations.rollback !== undefined) rows.push(`- Rollback: ${operations.rollback}`);
  return rows.length === 0 ? [] : ["## Operations", "", ...rows, ""];
}

function risksSection(plan: AssembledPlan): string[] {
  return ["## Risks", "", ...riskTable(plan), ""];
}

function openQuestionsSection(questions: ArchitectureSectionData["openQuestions"]): string[] {
  if (questions === undefined || questions.length === 0) return ["## Open questions", "", "None recorded.", ""];
  return ["## Open questions", "", ...questions.map((item) => `- ${item.question} Default: ${item.default}`), ""];
}

function stackSection(plan: AssembledPlan): string[] {
  return [
    "## Stack and conventions",
    "",
    "### Pinned tech stack",
    "",
    "| Technology | Version | Boundary |",
    "| --- | --- | --- |",
    ...plan.stack.map((item) => `| ${item.name} | ${item.version} | ${item.boundary} |`),
    "",
    "### Repository topology",
    "",
    ...plan.topology.map((dir) => `- \`${dir}\``),
    "",
    "### Shared conventions",
    "",
    ...plan.conventions.map((item) => `- ${item}`),
    "",
    plan.errorEnvelope.length > 0 ? "```ts\n" + plan.errorEnvelope + "\n```" : "",
    "",
    ...(plan.adrs.length > 0 ? ["### Architecture decisions", "", ...plan.adrs.flatMap(decisionBlock)] : []),
  ];
}

const sentence = (text: string): string => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/** One decision: the choice, what else was possible, what it costs, when to look again. Old plans have the choice only. */
function decisionBlock(adr: AssembledPlan["adrs"][number]): string[] {
  const record = [
    ...(adr.otherOptions ?? []).map((one) => `- Also possible: ${sentence(one.option)} Not taken: ${sentence(one.whyNot)}`),
    ...(adr.worse ? [`- What gets worse: ${sentence(adr.worse)}`] : []),
    ...(adr.rethinkWhen ? [`- Think again when: ${sentence(adr.rethinkWhen)}`] : []),
  ];
  return [`#### ${adr.title}`, "", adr.choice, "", ...(record.length > 0 ? [...record, ""] : [])];
}

function environmentSection(plan: AssembledPlan): string[] {
  if (plan.env.length === 0) return [];
  return [
    "## Environment",
    "",
    "| Variable | Required | Description |",
    "| --- | --- | --- |",
    ...plan.env.map((item) => `| ${item.name} | ${item.required ? "yes" : "no"} | ${item.description} |`),
    "",
  ];
}

/** Every narrative citation, once, in a final list. */
/** One line per feature, linked to its own file under features/. */
function featuresSection(plan: AssembledPlan): string[] {
  if (plan.features.length === 0) return [];
  return [
    "## Features",
    "",
    ...plan.features.map((feature) => `- [${feature.id}](features/${feature.id}.md): ${feature.title}`),
    "",
  ];
}

function sourcesSection(cited: Cited): string[] {
  if (cited.size === 0) return [];
  return ["## Sources", "", ...[...cited].sort((a, b) => a.localeCompare(b)).map((id) => `- \`${id}\``), ""];
}

function decisionText(found: { readonly title: string; readonly text: string } | undefined): string {
  return found ? (found.text.trim().length > 0 ? found.text.trim() : found.title.trim()) : "";
}

/** Built from the product purpose and audience decisions; says so plainly when they are missing. */
function overviewParagraph(plan: AssembledPlan, data: ArchitectureSectionData): string {
  const purpose = decisionText(findPurposeDecision(plan.decisions));
  const audience = decisionText(findAudienceDecision(plan.decisions));
  const features = plan.features.length > 0 ? `${String(plan.features.length)} features: ${plan.features.map((f) => f.title).join(", ")}.` : "";
  const parts = [
    data.problem !== undefined && data.problem.trim().length > 0 ? `Problem: ${data.problem.replace(/\s+/g, " ").trim()}` : "",
    purpose.length > 0 ? `Purpose: ${purpose.replace(/\s+/g, " ")}` : "",
    audience.length > 0 ? `Audience: ${audience.replace(/\s+/g, " ")}` : "",
    data.users !== undefined && data.users.trim().length > 0 ? `Users: ${data.users.replace(/\s+/g, " ").trim()}` : "",
    features,
  ].filter((part) => part.length > 0);
  return parts.length > 0
    ? parts.join("\n\n")
    : "No product-purpose or audience decision was recorded, so this overview cannot say what the product is for.";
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

