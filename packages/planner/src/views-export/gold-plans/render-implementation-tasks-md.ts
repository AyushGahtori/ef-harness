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
  for (const task of numbered) lines.push(renderTask(task.number ?? 0, task), "");
  return lines.join("\n");
}

function dependsOnText(task: GoldTask): string {
  const deps = task.deps ?? task.dependsOn.map((id) => ({ id, number: null as number | null }));
  if (deps.length === 0) return "none";
  return deps
    .map((dep) => (dep.number === null ? `unresolved: ${dep.id}` : `Task ${pad(dep.number)} (${dep.id})`))
    .join(", ");
}

function renderTask(number: number, task: GoldTask): string {
  const label = `Task ${pad(number)}`;
  return [
    `## ${label} ${task.title}`,
    "",
    `- Task ID & Wave: ${label} / wave ${String(task.wave)} (${task.id})`,
    `- Level: ${task.level}`,
    `- Depends On: ${dependsOnText(task)}`,
    `- Git Branch: task/${pad(number)}-${slug(task.id)}`,
    `- Owned Write Scope: ${task.writeScope.join(", ") || "see feature root"}`,
    "",
    "#### Scope And Implementation Requirements",
    "",
    ...(task.steps && task.steps.length > 0 ? task.steps.map((step) => `- [ ] ${step}`) : [`- [ ] ${task.goal}`]),
    "",
    "#### Edge Cases And Failure Modes",
    "",
    ...task.checks.filter((check) => /negative|boundary|invalid/i.test(check.id + check.input)).map((check) => `- ${check.input}`),
    task.checks.length === 0 ? "- Reject invalid input before any write." : "",
    "",
    "#### Bug Prevention And Invariants",
    "",
    "- Keep write scope disjoint and do not merge this branch.",
    "",
    "#### Multi-Agent Harmony And Branch Isolation",
    "",
    `- Commit only on task/${pad(number)}-${slug(task.id)} and record the handoff at .agent-handoffs/task-${pad(number)}.md.`,
    "",
    "#### Verification, Testing And Acceptance Criteria",
    "",
    ...(task.expectedOutputs ?? []).map((output) => `- Expected output exists: \`${output}\``),
    ...task.checks.map((check) => `- ${check.id} (${check.kind}) \`${check.entryPoint}\` ${check.exportName} input: ${check.input} expected: ${check.expected} \`${check.assertion}\``),
  ].filter((line) => line !== undefined).join("\n");
}

function pad(value: number): string {
  return String(value).padStart(3, "0");
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "task";
}
