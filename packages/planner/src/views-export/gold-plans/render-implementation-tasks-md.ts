import type { AssembledPlan } from "./assemble.js";
import type { GoldTask } from "./types.js";

export function renderImplementationTasks(plan: AssembledPlan): string {
  const numbered = plan.tasks;
  const last = numbered.at(-1)?.number ?? 0;
  const lines = [
    "# Implementation tasks",
    "",
    "## Purpose And Scope",
    "",
    `Tasks Task 001 through Task ${pad(last)}. ${String(plan.features.length)} active features.`,
    "",
    "## Architectural Ground Truth And Non-Negotiable Invariants",
    "",
    ...plan.conventions.map((item) => `- ${item}`),
    plan.errorEnvelope.length > 0 ? `- Error envelope: ${plan.errorEnvelope}` : "- Use the shared error envelope.",
    "",
    "## Multi-Agent Git Worktree, Branch And Harmony Protocol",
    "",
    "Each task uses branch `task/NNN-<slug>`, commits only on that branch, and writes `.agent-handoffs/task-NNN.md`.",
    "",
    "## Target Code Map",
    "",
    ...plan.features.map((feature) => `- ${feature.id}`),
    "",
    "## Complete Traceability Matrix",
    "",
    ...plan.entities.map((entity) => `- ${entity.table} owned by ${entity.owner}`),
    "",
    "## Tasks",
    "",
  ];
  for (const task of numbered) lines.push(renderTask(plan, task.number ?? 0, task), "");
  return lines.join("\n");
}

function dependsOnText(task: GoldTask): string {
  const deps = task.deps ?? task.dependsOn.map((id) => ({ id, number: null as number | null }));
  if (deps.length === 0) return "none";
  return deps
    .map((dep) => (dep.number === null ? `unresolved: ${dep.id}` : `Task ${pad(dep.number)} (${dep.id})`))
    .join(", ");
}

const tick = (value: string): string => `\`${value}\``;

/** Path to type-check or test with: the check's own test file when it names one, else the feature's test folder. */
function testTarget(task: GoldTask): string {
  const named =
    task.checks.map((check) => check.entryPoint).find((entry) => /\.(?:spec|test)\.[a-z]+$/i.test(entry)) ??
    (task.files ?? task.writeScope).find((file) => /\.(?:spec|test)\.[a-z]+$/i.test(file));
  if (named !== undefined) return named;
  const root = (task.files ?? task.writeScope).find((file) => file.includes("/")) ?? "";
  const feature = root.split("/").slice(0, 3).join("/");
  return feature === "" ? "tests" : feature.replace(/^src\//, "tests/");
}

function renderTask(plan: AssembledPlan, number: number, task: GoldTask): string {
  const label = `Task ${pad(number)}`;
  const byId = new Map(plan.tasks.map((item) => [item.id, item.number ?? 0] as const));
  const ref = (id: string): string => {
    const n = byId.get(id);
    return n === undefined || n === 0 ? id : `Task ${pad(n)} (${id})`;
  };
  const detail = task.detail;
  const consumers = (detail?.handoff_to ?? []).map((item) => ref(item.task));
  const consumed = (task.contractIds ?? []).filter((id) => plan.contracts.some((contract) => contract.id === id && contract.producer !== task.featureId));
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
    `- Depends On: ${dependsOnText(task)}`,
    `- Git Branch: task/${pad(number)}-${slug(task.id)}`,
    `- Owned Write Scope: ${task.writeScope.length === 0 ? "see feature root" : task.writeScope.map(tick).join(", ")}`,
    contractsLine,
    ...(entities.length > 0 ? [`- Entities Touched: ${entities.join(", ")}`] : []),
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
    ...(detail ? detail.edge_cases.map((item) => `- **${item.case}**: ${item.handling}`) : []),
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
    `- Commit only on task/${pad(number)}-${slug(task.id)} and record the handoff at .agent-handoffs/task-${pad(number)}.md.`,
    ...(detail && detail.handoff_to.length > 0
      ? detail.handoff_to.map((item) => `- Handoff to ${ref(item.task)}: it ${item.what}.`)
      : [`- Handoff: none. No task depends on ${label}${task.type === "feature_integration" || task.type === "completion" ? ", because it closes its feature or the whole build" : ", so its result is read only through its own checks"}.`]),
    "",
    "#### Verification, Testing And Acceptance Criteria",
    "",
    ...(task.expectedOutputs ?? []).map((output) => `- Confirm after the steps run: Expected output exists: ${tick(output)}`),
    ...task.checks.map((check) => `- ${check.id} (${check.kind}) ${tick(check.entryPoint)} ${check.exportName} input: ${check.input} expected: ${check.expected} ${tick(check.assertion)}`),
    `- Run ${tick(`pnpm exec vitest run ${testTarget(task)}`)} and ${tick("pnpm exec tsc --noEmit")}; both must pass.`,
    `- Acceptance: ${detail?.acceptance ?? `${task.title} is complete when its checks pass.`}`,
  ];
  return lines.filter((line) => line !== undefined).join("\n");
}

function pad(value: number): string {
  return String(value).padStart(3, "0");
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "task";
}
