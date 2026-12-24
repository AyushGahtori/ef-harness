/** `.ef-harness/plans/PRODUCT.md`, the first file to read, and the link to it from the other plan files. */
import fs from "node:fs";
import path from "node:path";
import { inVersionOne } from "./parse.js";
import { permissionWords } from "./requirements.js";
import type { ProductPlan, ProductPlanRecord } from "./types.js";

export const PRODUCT_DOC = "PRODUCT.md";
const LINK = `Read first: [${PRODUCT_DOC}](${PRODUCT_DOC}) says what version 1 does and why.`;

const cell = (value: string): string => value.replace(/\|/g, "\\|");

export function renderProductMd(record: ProductPlanRecord): string {
  const { plan, problems, sources } = record;
  const from = (basis: readonly string[]): string => {
    const answers = basis.flatMap((id) => (sources[id] !== undefined ? [sources[id]] : []));
    return answers.length > 0 ? `from your answer: ${answers.join("; ")}` : "proposed by EF";
  };
  const section = (title: string, lines: readonly string[]): string[] => (lines.length === 0 ? [] : [`## ${title}`, "", ...lines, ""]);
  const capability = (item: ProductPlan["capabilities"][number]): string[] => [
    `### ${item.title}`,
    "",
    `${item.story} (${item.actor}, ${item.priority}; ${from(item.basis)})`,
    ...(item.reason === "" ? [] : ["", `Why: ${item.reason}`]),
    ...(item.acceptance.length === 0 ? [] : ["", "It is done when:", ...item.acceptance.map((one) => `- Given ${one.given || "the app is open"}, when ${one.when}, then ${one.then}`)]),
    ...(item.failure_cases.length === 0 ? [] : ["", "When something goes wrong:", ...item.failure_cases.map((one) => `- ${one.goes_wrong}: ${one.sees}`)]),
    "",
  ];
  const waits = (priority: "later" | "no"): string[] =>
    plan.capabilities.filter((item) => item.priority === priority).map((item) => `- **${item.title}**: ${item.reason} (${from(item.basis)})`);
  return [
    "# What the first version is, and why",
    "",
    ...section("Still open in this plan", problems.map((problem) => `- ${problem}`)),
    ...section("The problem", [plan.problem, "", `Version 1 is good when: ${plan.success}`]),
    ...section("Who it is for", plan.actors.map((item) => `- **${item.name}** (${item.signs_in ? "signs in" : "no account"}): ${item.wants}`)),
    ...section("Version 1", plan.capabilities.filter((item) => inVersionOne(item.priority)).flatMap(capability)),
    ...section("Comes later", waits("later")),
    ...section("Will not do", waits("no")),
    ...section("Nothing was left out", plan.nothing_left_out === "" ? [] : [plan.nothing_left_out]),
    ...section(
      "Who may do what",
      plan.permissions.length === 0
        ? []
        : ["| Who | What | Allowed |", "| --- | --- | --- |", ...plan.permissions.map((item) => `| ${cell(item.actor)} | ${cell(permissionWords(item))} | ${item.allowed ? "yes" : "no"} |`)],
    ),
    ...section("States", plan.lifecycles.map((life) => `- **${life.thing}**: ${life.states.join(", ")}. ${life.moves.map((move) => `${move.from} to ${move.to} (${move.actor})`).join("; ")}`)),
    ...section("Rules", plan.rules.map((item) => `- ${item.text} (${from(item.basis)})`)),
    ...section("Assumptions", plan.assumptions.map((item) => `- ${item.text} Why: ${item.why} If this is wrong: ${item.if_wrong}`)),
    ...section("Where two answers disagreed", plan.settled_conflicts.filter((item) => item.reason !== "").map((item) => `- ${item.reason}`)),
    ...section(
      "What apps of this kind need",
      plan.patterns.map((item) => {
        const source = item.source === "general_knowledge" ? "general knowledge, not checked against a source" : `source ${item.source}`;
        return `- ${item.pattern} (${item.use}): ${item.reason}${item.mistake === "" ? "" : ` Usual mistake: ${item.mistake}`} (${source})`;
      }),
    ),
    ...section(
      "Sources",
      (record.research ?? []).length === 0
        ? ["No source was looked up. What this says about apps of this kind is general knowledge."]
        : (record.research ?? []).map((fact) => `- ${fact.claim}${fact.quote ? ` "${fact.quote}"` : ""} <${fact.url}>`),
    ),
  ].join("\n");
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
