import type { AssembledPlan } from "./assemble.js";
import type { GoldTask } from "./types.js";

const PHASE0 = [
  ["P0.1", "Project scaffold and lockfile"],
  ["P0.2", "Database schema and migration runner"],
  ["P0.3", "Auth skeleton"],
  ["P0.4", "Design system and styleguide route"],
  ["P0.5", "Shared types"],
  ["P0.6", "Smoke harness"],
  ["P0.7", "Health and clock"],
  ["P0.8", "Preview entry"],
] as const;

export function renderImplementationTasks(plan: AssembledPlan): string {
  const numbered: Array<{ readonly number: number; readonly task: GoldTask }> = [];
  PHASE0.forEach((entry, index) => {
    numbered.push({
      number: index + 1,
      task: {
        id: entry[0],
        title: entry[1],
        featureId: "phase0-foundation",
        level: "Junior",
        writeScope: entry[0] === "P0.2" ? ["db/schema.sql", "db/migrations/**"] : ["package.json"],
        dependsOn: index === 0 ? [] : ["P0.1"],
        goal: entry[1],
        checks: [],
        wave: 0,
      },
    });
  });
  const ordered = [...plan.tasks].sort((left, right) => left.wave - right.wave || left.featureId.localeCompare(right.featureId) || left.id.localeCompare(right.id));
  for (const task of ordered) numbered.push({ number: numbered.length + 1, task });
  const finalNumber = numbered.length + 1;
  const lines = [
    "# Implementation tasks",
    "",
    "## Purpose And Scope",
    "",
    `Tasks Task 001 through Task ${pad(finalNumber)}. ${String(plan.features.length)} active features.`,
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
  for (const item of numbered) lines.push(renderTask(item.number, item.task), "");
  lines.push(renderTask(finalNumber, {
    id: "FI-APP",
    title: "Full-application wiring, seed verification, and end-to-end journey",
    featureId: "phase0-foundation",
    level: "Senior",
    writeScope: ["src/**", "e2e/**"],
    dependsOn: plan.features.map((feature) => feature.id),
    goal: "Wire every feature route into the app entry, apply schema.sql, seed fixtures, and run the end-to-end journey.",
    checks: [{
      id: "CHK-E2E",
      kind: "ui",
      entryPoint: "e2e/journey.spec.ts",
      exportName: "",
      input: "shopper completes the primary journey",
      expected: "the journey reaches the confirmation screen",
      assertion: "expect(page.getByRole('status')).toBeVisible()",
    }],
    wave: 99,
  }));
  return lines.join("\n");
}

function renderTask(number: number, task: GoldTask): string {
  const label = `Task ${pad(number)}`;
  return [
    `## ${label} ${task.title}`,
    "",
    `- Task ID & Wave: ${label} / wave ${String(task.wave)} (${task.id})`,
    `- Level: ${task.level}`,
    `- Depends On: ${task.dependsOn.join(", ") || "none"}`,
    `- Git Branch: task/${pad(number)}-${slug(task.id)}`,
    `- Owned Write Scope: ${task.writeScope.join(", ") || "see feature root"}`,
    "",
    "#### Scope And Implementation Requirements",
    "",
    `- [ ] ${task.goal}`,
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
    ...task.checks.map((check) => `- ${check.id} (${check.kind}) \`${check.entryPoint}\` ${check.exportName} input: ${check.input} expected: ${check.expected} \`${check.assertion}\``),
  ].filter((line) => line !== undefined).join("\n");
}

function pad(value: number): string {
  return String(value).padStart(3, "0");
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "task";
}
