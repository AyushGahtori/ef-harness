import { testFileOf, TEST_RUNNER } from "../../feature-plan/task-tests.js";
import type { AssembledPlan } from "./assemble.js";
import { makesContract } from "./route-use.js";
import type { GoldTask } from "./types.js";

export interface DocFile {
  readonly path: string;
  readonly body: string;
}

/** The index (shared rules once, then a table) and one file per task under `tasks/`. */
export interface TaskDocuments {
  readonly index: string;
  readonly files: readonly DocFile[];
}

/** Task numbers are at least three digits, and as wide as the task count needs. */
export function taskNumberWidth(count: number): number {
  return Math.max(3, String(count).length);
}

const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

/** `[a-z0-9-]` only, at most 50 characters, and never a Windows device name. */
export function taskSlug(id: string): string {
  const base = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/g, "");
  const slug = base.length > 0 ? base : "task";
  return RESERVED_NAME.test(slug) ? `${slug}-task` : slug;
}

/** `NNN-<slug>.md`: the number makes every file name unique, so the slug cannot collide. */
export function taskFileName(number: number, id: string, width: number): string {
  return `${String(number).padStart(width, "0")}-${taskSlug(id)}.md`;
}

interface Context {
  readonly plan: AssembledPlan;
  readonly width: number;
  readonly numberOf: ReadonlyMap<string, number>;
  readonly fileOf: ReadonlyMap<string, string>;
}

export function renderImplementationTasks(plan: AssembledPlan): TaskDocuments {
  const width = taskNumberWidth(plan.tasks.length);
  const numberOf = new Map(plan.tasks.map((task) => [task.id, task.number ?? 0] as const));
  const fileOf = new Map(plan.tasks.map((task) => [task.id, taskFileName(task.number ?? 0, task.id, width)] as const));
  const context: Context = { plan, width, numberOf, fileOf };
  return {
    index: renderIndex(context),
    files: plan.tasks.map((task) => ({ path: `tasks/${fileOf.get(task.id) ?? ""}`, body: renderTaskFile(context, task) })),
  };
}

const tick = (value: string): string => `\`${value}\``;
const cell = (value: string): string => value.replaceAll("|", "\\|");

function padOf(context: Context): (value: number) => string {
  return (value: number): string => String(value).padStart(context.width, "0");
}

function renderIndex(context: Context): string {
  const { plan } = context;
  const pad = padOf(context);
  const last = plan.tasks.at(-1)?.number ?? 0;
  const lines = [
    "# Implementation tasks",
    "",
    "## Purpose And Scope",
    "",
    `Tasks ${pad(1)} through ${pad(last)}, one file each under [tasks/](tasks/). ${String(plan.features.length)} active features.`,
    "",
    "## Shared Rules",
    "",
    "Every task follows these rules. The task files do not repeat them.",
    "",
    "### Architectural Ground Truth And Non-Negotiable Invariants",
    "",
    ...[...plan.conventions, ...(plan.blocks ?? [])].map((item) => `- ${item}`),
    plan.errorEnvelope.length > 0 ? `- Error envelope: ${plan.errorEnvelope}` : "- Use the shared error envelope.",
    "",
    "### Multi-Agent Git Worktree, Branch And Harmony Protocol",
    "",
    "Each task uses branch `task/NNN-<slug>`, commits only on that branch, and writes `.agent-handoffs/task-NNN.md`.",
    plan.testCommand === undefined ? "Run the task's own tests and `pnpm exec tsc --noEmit` before handing off." : "Run the task's own tests before handing off.",
    "",
    "### Target Code Map",
    "",
    ...plan.features.map((feature) => `- ${feature.id}`),
    "",
    "### Complete Traceability Matrix",
    "",
    ...plan.entities.map((entity) => `- ${entity.table} owned by ${entity.owner}`),
    "",
    "## Tasks",
    "",
    "| Task | Title | Wave | Level | Depends on | File |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const task of plan.tasks) {
    const file = context.fileOf.get(task.id) ?? "";
    lines.push(
      `| ${pad(task.number ?? 0)} | ${cell(task.title)} | ${String(task.wave)} | ${task.level} | ${indexDependsOn(context, task)} | [${file}](tasks/${file}) |`,
    );
  }
  lines.push("", ...askedSection(context));
  return lines.join("\n");
}

/** The person's own words for what they get, and the tasks that build each. */
function askedSection(context: Context): string[] {
  const asked = context.plan.asked ?? [];
  if (asked.length === 0) return [];
  const link = (id: string): string => {
    const number = padOf(context)(context.numberOf.get(id) ?? 0);
    return `[${number}](tasks/${context.fileOf.get(id) ?? ""})`;
  };
  return [
    "## What you asked for and which tasks build it",
    "",
    "| What you asked for | Built by task | Cases the journey shows |",
    "| --- | --- | --- |",
    ...asked.map((item) => {
      const none = item.byAbsence === true ? "nothing to build: it holds because this is left out (no separate check)" : "no task yet (open point)";
      const built = item.taskIds.length === 0 ? none : item.taskIds.map(link).join(", ");
      return `| ${cell(item.title)} | ${built} | ${item.journey ? `${String(item.journey.shown)} of ${String(item.journey.of)}` : ""} |`;
    }),
    "",
  ];
}

/** Numbers only, for the index table; an unknown dependency is named, never hidden. */
function indexDependsOn(context: Context, task: GoldTask): string {
  const pad = padOf(context);
  const deps = task.deps ?? task.dependsOn.map((id) => ({ id, number: null as number | null }));
  if (deps.length === 0) return "none";
  return deps.map((dep) => (dep.number === null ? `unresolved: ${dep.id}` : pad(dep.number))).join(", ");
}

/** A dependency as a link to its own task file; an unknown one stays as plain text. */
function dependsOnLinks(context: Context, task: GoldTask): string {
  const pad = padOf(context);
  const deps = task.deps ?? task.dependsOn.map((id) => ({ id, number: null as number | null }));
  if (deps.length === 0) return "none";
  return deps
    .map((dep) => {
      if (dep.number === null) return `unresolved: ${dep.id}`;
      const file = context.fileOf.get(dep.id);
      return file === undefined ? `Task ${pad(dep.number)} (${dep.id})` : `[Task ${pad(dep.number)} (${dep.id})](${file})`;
    })
    .join(", ");
}

/** A behaviour check. File-exists lines are omitted once a task has one of these. */
function hasRealCheck(task: GoldTask): boolean {
  return task.checks.some((check) => {
    const expected = check.expected.trim();
    return expected.length > 0 && !/^file exists$/i.test(expected);
  });
}

function deliversLine(context: Context, task: GoldTask): string[] {
  const titles = (task.delivers ?? []).flatMap((id) => context.plan.asked?.find((item) => item.id === id)?.title ?? []);
  return [...(titles.length === 0 ? [] : [`- Delivers: ${titles.join("; ")}`]), ...(task.reviewNote ? [`- Review note: ${task.reviewNote}`] : [])];
}

/** How to see that the task works. An existing repository has its own command, or none that EF knows of. */
function runLine(plan: AssembledPlan, task: GoldTask): string {
  if (plan.testCommand !== undefined) {
    return plan.testCommand === null ? "- The checks above must pass." : `- Run ${tick(plan.testCommand)}; it must pass.`;
  }
  const tests = testFileOf(task.writeScope);
  return tests === null
    ? `- Run ${tick("pnpm exec tsc --noEmit")}; it must pass with ${task.writeScope.map(tick).join(", ")} in place.`
    : `- Run ${tick(`node ${TEST_RUNNER} ${tests}`)} and ${tick("pnpm exec tsc --noEmit")}; both must pass.`;
}

function renderTaskFile(context: Context, task: GoldTask): string {
  const { plan } = context;
  const pad = padOf(context);
  const number = task.number ?? 0;
  const label = `Task ${pad(number)}`;
  const starter = task.type === "phase0" && plan.testCommand === undefined;
  const branch = `task/${pad(number)}-${taskSlug(task.id)}`;
  const ref = (id: string): string => {
    const n = context.numberOf.get(id);
    const file = context.fileOf.get(id);
    return n === undefined || n === 0 || file === undefined ? id : `[Task ${pad(n)} (${id})](${file})`;
  };
  const detail = task.detail;
  const consumers = (detail?.handoff_to ?? []).map((item) => ref(item.task));
  const consumed = (task.contractIds ?? []).filter((id) => plan.contracts.some((contract) => contract.id === id && !makesContract(task, contract, plan.tasks)));
  const produced = (task.contractIds ?? []).filter((id) => !consumed.includes(id));
  const producedNote =
    produced.length === 0
      ? ""
      : consumers.length > 0
        ? ` (read by ${consumers.join(", ")})`
        : " (final: no later task consumes it)";
  const contractsLine = `- Shared Contracts Consumed / Produced: consumes ${consumed.length === 0 ? "none" : consumed.map(tick).join(", ")}; produces ${produced.length === 0 ? "none" : produced.map(tick).join(", ")}${producedNote}${consumed.length === 0 && produced.length === 0 ? ` (${task.id} touches no contract)` : ""}`;
  const entities = (task.entityIds ?? []).map(tick);
  const lines = [
    `## ${label} ${task.title}`,
    "",
    `- Task ID & Wave: ${label} / wave ${String(task.wave)} (${task.id})`,
    `- Level: ${task.level}`,
    `- Depends On: ${dependsOnLinks(context, task)}`,
    ...deliversLine(context, task),
    `- Git Branch: ${branch}`,
    `- Owned Write Scope: ${task.writeScope.length === 0 ? "see feature root" : task.writeScope.map(tick).join(", ")}`,
    contractsLine,
    ...(entities.length > 0 ? [`- Entities Touched: ${entities.join(", ")}`] : []),
    "",
    "#### Goal",
    "",
    task.goal.length > 0 ? task.goal : `${task.title}.`,
    "",
    "#### Scope And Implementation Requirements",
    "",
    ...(detail
      ? detail.scope_steps.map((step) =>
          step.title === step.detail ? `- [ ] ${step.detail} (${tick(step.file)})` : `- [ ] **${step.title}** (${tick(step.file)}): ${step.detail}`,
        )
      : task.steps && task.steps.length > 0
        ? task.steps.map((step) => `- [ ] ${step}`)
        : [`- [ ] ${task.goal}`]),
    "",
    "#### Edge Cases And Failure Modes",
    "",
    ...(starter ? ["None of its own: EF writes this task from its starter and no AI is asked."] : detail ? detail.edge_cases.map((item) => `- **${item.case}**: ${item.handling}`) : []),
    "",
    "#### Bug Prevention And Invariants",
    "",
    ...(detail
      ? detail.invariants.map((item) => {
          const source = plan.sources.get(item.source_id);
          const expanded = source !== undefined && !item.rule.includes(source) ? ` Source: ${source}.` : "";
          return `- **${item.name}** (${tick(item.source_id)}): ${item.rule}${expanded}`;
        })
      : []),
    "",
    "#### Interfaces And Handoffs",
    "",
    ...(detail && detail.exports.length > 0
      ? detail.exports.map((item) => `- Exports ${tick(item.name)} (${item.kind}): ${item.signature}`)
      : [`- Exports: none; ${task.id} adds no name that later tasks import.`]),
    ...(task.deps ?? [])
      .filter((dep) => dep.number !== null)
      .flatMap((dep) => {
        const upstream = plan.tasks.find((item) => item.id === dep.id);
        const names = upstream?.detail?.exports.map((item) => item.name) ?? [];
        return names.length === 0 ? [] : [`- Consumes from Task ${pad(dep.number ?? 0)} (${dep.id}): ${names.map(tick).join(", ")}`];
      }),
    "",
    "#### Multi-Agent Harmony And Branch Isolation",
    "",
    `- Commit only on ${branch} and record the handoff at .agent-handoffs/task-${pad(number)}.md.`,
    ...(detail && detail.handoff_to.length > 0
      ? detail.handoff_to.map((item) => `- Handoff to ${ref(item.task)}: it ${item.what}.`)
      : [`- Handoff: none. No task depends on ${label}${task.type === "feature_integration" || task.type === "completion" ? ", because it closes its feature or the whole build" : ", so its result is read only through its own checks"}.`]),
    "",
    "#### Verification, Testing And Acceptance Criteria",
    "",
    ...(starter ? ["- Before the first feature task EF checks the starter as a whole: the packages install from the lock file, the app passes the type check and builds, and no key or password is in the files. This does not show that any feature works."] : []),
    ...(hasRealCheck(task) ? [] : (task.expectedOutputs ?? []).map((output) => `- Confirm after the steps run: Expected output exists: ${tick(output)}`)),
    ...task.checks.map((check) => `- ${check.id} (${check.kind}) ${tick(check.entryPoint)} ${check.exportName} input: ${check.input} expected: ${check.expected} ${tick(check.assertion)}`),
    ...(starter ? [] : [runLine(plan, task)]),
    `- Acceptance (definition of done): ${detail?.acceptance ?? `${task.title} is complete when its checks pass.`}`,
    "",
    `Index: [IMPLEMENTATION_TASKS.md](../IMPLEMENTATION_TASKS.md).`,
    "",
  ];
  return lines.filter((line) => line !== undefined).join("\n");
}
