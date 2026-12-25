import { signInRule } from "./route-use.js";
import type { AssembledPlan } from "./assemble.js";
import type { DocFile } from "./render-implementation-tasks-md.js";
import { taskSlug } from "./render-implementation-tasks-md.js";
import { narrativeLines } from "./render-topic-docs.js";
import { hasStateMachineDiagram } from "./render-state-machine.js";

type Contract = AssembledPlan["contracts"][number];
type Entity = AssembledPlan["entities"][number];
type Column = Entity["columns"][number];

/** A generated reference file never runs past this many lines; past it the file becomes an index over parts. */
export const MAX_REFERENCE_LINES = 500;

/** Lines a part spends on its title and back links, so a part stays under the limit with them. */
const PART_HEADER_LINES = 8;

/** A group of self-contained blocks (one contract, one entity, one state machine); a part holds whole blocks only. */
interface Group {
  readonly slug: string;
  readonly label: string;
  readonly heading: readonly string[];
  readonly blocks: readonly (readonly string[])[];
}

/** The parts of a reference: its narrative intro and its groups. `rel` is the path from the file back to the plan root. */
interface Reference {
  readonly intro: readonly string[];
  readonly groups: readonly Group[];
}

/**
 * `docs/<base>.md` as one file when it fits in MAX_REFERENCE_LINES. Otherwise it becomes an index, and each
 * group is written as one or more parts under `docs/<base>/`, every part under the limit.
 */
function referenceFiles(base: string, title: string, build: (rel: string) => Reference): DocFile[] {
  const whole = build("../");
  const head = [`# ${title}`, "", "Part of [ARCHITECTURE.md](../ARCHITECTURE.md).", ""];
  const wholeBody = [...head, ...whole.intro, ...whole.groups.flatMap((group) => [...group.heading, "", ...group.blocks.flat(), ""])].join("\n");
  if (lineCount(wholeBody) <= MAX_REFERENCE_LINES) return [{ path: `docs/${base}.md`, body: wholeBody }];
  const parts = build("../../");
  const index = [...head, ...whole.intro, "## Parts", ""];
  const files: DocFile[] = [];
  for (const group of parts.groups) {
    const packed = pack(group.blocks, MAX_REFERENCE_LINES - PART_HEADER_LINES - lineCount(group.heading.join("\n")));
    packed.forEach((blocks, position) => {
      const slug = position === 0 ? group.slug : `${group.slug}-${String(position + 1)}`;
      const label = packed.length > 1 ? `${group.label} (part ${String(position + 1)})` : group.label;
      index.push(`- [${label}](${base}/${slug}.md)`);
      files.push({
        path: `docs/${base}/${slug}.md`,
        body: [
          `# ${title}: ${label}`,
          "",
          `Part of [${title}](../${base}.md), itself part of [ARCHITECTURE.md](../../ARCHITECTURE.md).`,
          "",
          ...group.heading,
          "",
          ...blocks.flat(),
        ].join("\n"),
      });
    });
  }
  index.push("");
  return [{ path: `docs/${base}.md`, body: index.join("\n") }, ...files];
}

/** Lines in printed text. A string element may hold several lines (a schema does), so array length is not a line count. */
function lineCount(text: string): number {
  return text.split("\n").length;
}

/** Consecutive blocks packed into parts of at most `budget` lines; a block is never split. */
function pack(blocks: readonly (readonly string[])[], budget: number): (readonly string[])[][] {
  const parts: (readonly string[])[][] = [];
  let current: (readonly string[])[] = [];
  let size = 0;
  for (const block of blocks) {
    const lines = lineCount(block.join("\n"));
    if (current.length > 0 && size + lines > budget) {
      parts.push(current);
      current = [];
      size = 0;
    }
    current.push(block);
    size += lines;
  }
  if (current.length > 0 || parts.length === 0) parts.push(current);
  return parts;
}

/** `docs/api.md`: the api narrative, then every contract's producer, consumers, types, statuses and schema. */
export function renderApiReference(plan: AssembledPlan): DocFile[] {
  const intro = plan.narrative.filter((section) => section.kind === "api").flatMap((section) => narrativeLines(section));
  if (plan.contracts.length === 0 && intro.length === 0) return [];
  return referenceFiles("api", "API", () => ({
    intro,
    groups: groupBy(plan.contracts, (contract) => (contract.producer.length > 0 ? contract.producer : "unassigned")).map(
      ({ label, items }) => ({
        slug: taskSlug(label),
        label,
        heading: [`## Producer ${label}`],
        blocks: items.map((contract) => contractDetail(contract)),
      }),
    ),
  }));
}

/** `docs/data-model.md`: the data narrative, the DDL link, every entity by owner, and the state machines. */
export function renderDataReference(plan: AssembledPlan): DocFile[] {
  const narrative = plan.narrative.filter((section) => section.kind === "data").flatMap((section) => narrativeLines(section));
  if (plan.entities.length === 0 && narrative.length === 0) return [];
  return referenceFiles("data-model", "Data model", (rel) => {
    const groups: Group[] = groupBy(plan.entities, (entity) => (entity.owner.length > 0 ? entity.owner : "unassigned")).map(
      ({ label, items }) => ({
        slug: taskSlug(label),
        label: `Owner ${label}`,
        heading: [`## Owner ${label}`],
        blocks: items.map((entity) => entityDetail(entity)),
      }),
    );
    const machines = plan.entities.filter((entity) => entity.stateMachine !== undefined);
    if (machines.length > 0) {
      groups.push({
        slug: "state-machines",
        label: "State machines",
        heading: [
          "## State machines",
          "",
          ...(hasStateMachineDiagram(plan) ? [`All of them in one diagram: [state-machine](${rel}diagrams/state-machine.mmd).`] : []),
        ],
        blocks: machines.map((entity) => stateMachineBlock(entity)),
      });
    }
    return { intro: [...narrative, `Executable DDL: [schema.sql](${rel}schema.sql).`, ""], groups };
  });
}

/** One contract's details, as the API reference prints them. */
export function contractDetail(contract: Contract): string[] {
  return [
    contract.route.length > 0 ? `### ${contract.method === undefined ? "" : `${contract.method} `}${contract.route}` : `### ${contract.id.replace(/^contract:/, "")}`,
    "",
    `Producer: ${contract.producer.length > 0 ? contract.producer : "unassigned"}`,
    "",
    contract.calledBy !== undefined
      ? `Called by: ${contract.calledBy.join(", ") || "no page of this plan"}`
      : `Consumers: ${contract.consumers.join(", ") || "none named"}`,
    "",
    contract.route.length > 0 ? `Route: \`${contract.method === undefined ? "" : `${contract.method} `}${contract.route}\`` : "Route: none (not an HTTP endpoint)",
    "",
    ...(contract.route.length > 0 ? [`Sign-in: ${signInRule(contract)}`, ""] : []),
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
  ];
}

/** One entity's columns, indexes and unique constraints. */
export function entityDetail(entity: Entity): string[] {
  return [
    `### ${entity.table}`,
    "",
    `Owner: ${entity.owner}`,
    "",
    ...(entity.appendOnly === true ? ["Append-only: rows are never updated or deleted.", ""] : []),
    ...(entity.columns.some(hasColumnDetail)
      ? [
          "| Column | Type | Nullable | Constraints |",
          "| --- | --- | --- | --- |",
          ...entity.columns.map((column) => `| ${column.name} | ${column.type} | ${column.nullable ? "yes" : "no"} | ${columnConstraints(column)} |`),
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
  ];
}

/** One entity's Mermaid `stateDiagram-v2`, from its state machine. */
function stateMachineBlock(entity: Entity): string[] {
  const machine = entity.stateMachine as NonNullable<Entity["stateMachine"]>;
  const id = (state: string): string => state.replace(/[^A-Za-z0-9_]/g, "_");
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
}

function hasColumnDetail(column: Column): boolean {
  return column.unique === true || column.default !== undefined || column.enum !== undefined || column.references !== undefined;
}

function columnConstraints(column: Column): string {
  const parts: string[] = [];
  if (column.unique === true) parts.push("unique");
  if (column.default !== undefined) parts.push(`default ${column.default}`);
  if (column.enum !== undefined) parts.push(`one of ${column.enum.join(", ")}`);
  if (column.references !== undefined) {
    parts.push(`references ${column.references.table}(${column.references.column})${column.references.onDelete === undefined ? "" : ` on delete ${column.references.onDelete}`}`);
  }
  return parts.join("; ").replaceAll("|", "/");
}

/** Items grouped by a label, in first-seen order. */
function groupBy<T>(items: readonly T[], label: (item: T) => string): { label: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = label(item);
    const grouped = groups.get(key);
    if (grouped === undefined) groups.set(key, [item]);
    else grouped.push(item);
  }
  return [...groups].map(([name, grouped]) => ({ label: name, items: grouped }));
}
