/** `.ef-harness/plans/PRODUCT.md`, the first file to read, and the link to it from the other plan files. */
import fs from "node:fs";
import path from "node:path";
import { holdsByAbsence } from "./requirements.js";
import { hosted, reachLine, usedByOthers } from "./owner-pages.js";
import { inVersionOne } from "./parse.js";
import { permissionWords } from "./requirements.js";
import { type ScreenQuestion, unsettled, visibleTopics } from "./visible.js";
import type { NoSourceReason, ProductPlan, ProductPlanRecord } from "./types.js";

export const PRODUCT_DOC = "PRODUCT.md";
const LINK = `Read first: [${PRODUCT_DOC}](${PRODUCT_DOC}) says what version 1 does and why.`;

const SOURCE_CHARS = 90;

const NO_SOURCE: Readonly<Record<NoSourceReason, string>> = {
  off: "looking things up on the web is switched off in Settings",
  no_search: "your AI service has no web search that EF can use",
  offline: "this was planned without the internet",
  unknown_kind: "it was not yet clear what kind of app this is",
  failed: "the look-up on the web did not work this time",
  nothing: "the look-up on the web found no page it could use",
};

/** Only the facts the plan takes as a source are listed: one that changed nothing is dropped. */
function sourceLines({ plan, research = [], noSource }: ProductPlanRecord): string[] {
  if (research.length === 0) {
    return [`No source was looked up${noSource ? `, because ${NO_SOURCE[noSource]}` : ""}, so what this says about apps of this kind is general knowledge.`];
  }
  const used = new Set([...plan.capabilities, ...plan.patterns].map((item) => item.source));
  const lines = research.filter((fact) => used.has(fact.url)).map((fact) => `- ${fact.claim}${fact.quote ? ` "${fact.quote}"` : ""} <${fact.url}>`);
  return lines.length > 0 ? lines : ["The web was searched, but nothing found there changed this plan."];
}

/** A stored value of a choice ("owner_soft_delete", "not_applicable") is not something the person wrote. */
const isStoredValue = (value: string): boolean => /^not_applicable\b/.test(value) || /^[a-z0-9_.:,-]*$/.test(value);

/** Cut at a word, so a long answer stays one short line. */
function short(value: string): string {
  const line = value.replace(/\s+/g, " ").trim();
  if (line.length <= SOURCE_CHARS) return line;
  const cut = line.slice(0, SOURCE_CHARS + 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : SOURCE_CHARS).replace(/[.,;:]$/, "")}...`;
}

const cell = (value: string): string => value.replace(/\|/g, "\\|");

export function renderProductMd(record: ProductPlanRecord, questions: readonly ScreenQuestion[] = []): string {
  const { plan, problems, sources } = record;
  const open = [...problems, ...(record.unbuilt ?? []).map((title) => `No task builds this yet: ${title.replace(/[.\s]+$/, "")}.`)];
  /** Where an item comes from: one short line for each thing the person said, each named once. */
  const from = (basis: readonly string[]): string[] => {
    const known = basis.flatMap((id) => (sources[id] !== undefined ? [sources[id]] : []));
    const said = [...new Set(known.filter((value) => !isStoredValue(value)).map(short))];
    if (said.length > 0) return said.map((words) => `From your answer: ${words}`);
    return [known.length > 0 ? "From a choice you made" : "Proposed by EF"];
  };
  const under = (lines: readonly string[]): string => lines.map((line) => `\n  - ${line}`).join("");
  const section = (title: string, lines: readonly string[]): string[] => (lines.length === 0 ? [] : [`## ${title}`, "", ...lines, ""]);
  const capability = (item: ProductPlan["capabilities"][number]): string[] => [
    `### ${item.title}`,
    "",
    `${item.story} (${item.actor}, ${item.priority})`,
    "",
    ...from(item.basis).map((line) => `- ${line}`),
    ...(item.reason === "" && !item.source ? [] : ["", `Why: ${[item.reason, item.source ? `(looked up: <${item.source}>)` : ""].filter(Boolean).join(" ")}`]),
    ...(item.acceptance.length === 0 ? [] : ["", "It is done when:", ...item.acceptance.map((one) => `- Given ${one.given || "the app is open"}, when ${one.when}, then ${one.then}`)]),
    ...(item.failure_cases.length === 0 ? [] : ["", "When something goes wrong:", ...item.failure_cases.map((one) => `- ${one.goes_wrong}: ${one.sees}`)]),
    "",
  ];
  const waits = (priority: "later" | "no"): string[] =>
    plan.capabilities.filter((item) => item.priority === priority).map((item) => `- **${item.title}**: ${item.reason}${under(from(item.basis))}`);
  return [
    "# What the first version is, and why",
    "",
    ...section("Still open in this plan", open.map((problem) => `- ${problem}`)),
    ...section("Decided for you, and you will see it", [
      ...plan.assumptions.filter((item) => visibleTopics(item.text).length > 0).map((item) => `- ${item.text}`),
      ...unsettled(plan, questions).map((item) => `- ${item.question} Until you say otherwise: ${item.default}`),
    ]),
    ...section("The problem", [plan.problem, "", `Version 1 is good when: ${plan.success}`]),
    ...((record.screens ?? usedByOthers(plan)) && !hosted(plan, Object.values(record.sources)) ? section("Who can reach it", [reachLine(plan)]) : []),
    ...section("Who it is for", plan.actors.map((item) => `- **${item.name}** (${item.signs_in ? "signs in" : "no account"}): ${item.wants}`)),
    ...section("Version 1", plan.capabilities.filter((item) => inVersionOne(item.priority)).flatMap(capability)),
    ...section("Comes later", waits("later")),
    ...section("Will not do", waits("no")),
    ...section("Nothing was left out", plan.nothing_left_out === "" ? [] : [plan.nothing_left_out]),
    ...section(
      "Who may do what",
      plan.permissions.length === 0
        ? []
        : [
            "| Who | Action | On | Allowed |",
            "| --- | --- | --- | --- |",
            // An action that already names its object is not given it twice.
            ...plan.permissions.map(
              (item) => `| ${cell(item.actor)} | ${cell(item.action)} | ${permissionWords(item) === item.action ? "" : cell(item.object)} | ${item.allowed ? "yes" : "no"} |`,
            ),
          ],
    ),
    ...section("States", plan.lifecycles.map((life) => `- **${life.thing}**: ${life.states.join(", ")}. ${life.moves.map((move) => `${move.from} to ${move.to} (${move.actor})`).join("; ")}`)),
    ...section("Rules", plan.rules.map((item) => `- ${item.text}${under(from(item.basis))}`)),
    ...section("Assumptions", plan.assumptions.map((item) => `- ${item.text}${under([`Why: ${item.why}`, `If this is wrong: ${item.if_wrong}`])}`)),
    ...section("Where two answers disagreed", plan.settled_conflicts.filter((item) => item.reason !== "").map((item) => `- ${item.reason}`)),
    ...section(
      "What apps of this kind need",
      plan.patterns.map((item) => {
        const source = item.source === "general_knowledge" ? "general knowledge, not checked against a source" : `source ${item.source}`;
        return `- ${item.pattern} (${item.use}): ${item.reason}${item.mistake === "" ? "" : ` Usual mistake: ${item.mistake}`} (${source})`;
      }),
    ),
    ...section("Sources", sourceLines(record)),
  ].join("\n");
}

/** The wishes and rules of version 1 that no task of the feature plans delivers. None for plans without `delivers`. */
export function unbuiltTitles(plan: ProductPlan, featurePlans: readonly unknown[]): string[] {
  const delivers = featurePlans
    .flatMap((feature) => {
      const doc = feature as { tasks?: readonly { delivers?: unknown }[]; integration?: { delivers?: unknown } } | null;
      return [...(doc?.tasks ?? []), doc?.integration ?? {}];
    })
    .flatMap((task) => (Array.isArray(task.delivers) ? [task.delivers] : []));
  if (delivers.length === 0) return [];
  const built = new Set<unknown>(delivers.flat());
  return [
    ...plan.capabilities.filter((item) => inVersionOne(item.priority) && !built.has(item.id)).map((item) => item.title),
    ...plan.rules.filter((item) => !built.has(item.id) && !holdsByAbsence(item)).map((item) => item.text),
  ];
}

/** ARCHITECTURE.md and master-plan.md point to PRODUCT.md. Also run after a model rewrote one of them. */
export function linkProductDoc(dir: string): void {
  if (!fs.existsSync(path.join(dir, PRODUCT_DOC))) return;
  for (const name of ["ARCHITECTURE.md", "master-plan.md"]) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) continue;
    const body = fs.readFileSync(file, "utf8");
    if (body.includes(`(${PRODUCT_DOC})`)) continue;
    const lines = body.split("\n");
    const title = lines.findIndex((line) => line.startsWith("# "));
    lines.splice(title + 1, 0, "", LINK);
    fs.writeFileSync(file, lines.join("\n"), "utf8");
  }
}
