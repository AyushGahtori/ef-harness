import type { AssembledPlan } from "./assemble.js";
import type { GoldPlanInput } from "./types.js";

const pad = (value: number): string => String(value).padStart(3, "0");

/** Waves, crew, cost and the critical path, from the master plan and the numbered tasks. */
export function renderMasterPlanMd(plan: AssembledPlan, master: GoldPlanInput["masterPlan"]): string {
  const waves = [...new Set(plan.tasks.map((task) => task.wave))].sort((a, b) => a - b);
  const lines = [
    "# Master plan",
    "",
    `- Features: ${String(plan.features.length)}`,
    `- Tasks: ${String(plan.tasks.length)}`,
    `- Entities: ${String(plan.entities.length)}`,
    `- Contracts: ${String(plan.contracts.length)}`,
    "",
    "## Waves",
    "",
    "| Wave | Features | Tasks | Task range |",
    "| --- | --- | --- | --- |",
  ];
  for (const wave of waves) {
    const tasks = plan.tasks.filter((task) => task.wave === wave);
    const numbers = tasks.map((task) => task.number ?? 0);
    const features = [...new Set(tasks.map((task) => task.featureId))];
    const label = wave === 0 ? "0 (Phase 0)" : master && wave === master.completionWave.index ? `${String(wave)} (completion)` : String(wave);
    lines.push(
      `| ${label} | ${features.join(", ")} | ${String(tasks.length)} | Task ${pad(Math.min(...numbers))}-${pad(Math.max(...numbers))} |`,
    );
  }
  lines.push("", "## Crew per wave", "", "| Wave | Crew (tasks by level) |", "| --- | --- |");
  for (const wave of waves) {
    const counts = new Map<string, number>();
    for (const task of plan.tasks.filter((item) => item.wave === wave)) counts.set(task.level, (counts.get(task.level) ?? 0) + 1);
    lines.push(`| ${String(wave)} | ${[...counts].map(([level, count]) => `${String(count)} ${level}`).join(", ")} |`);
  }
  lines.push("", "## Cost and wall clock", "");
  const allocation = master?.allocation;
  if (allocation) {
    lines.push(
      `- Budget: ${allocation.totalUnits.toString()} ${allocation.currency} units (paperwork ${allocation.paperworkUnits.toString()}, build ${allocation.buildUnits.toString()}).`,
      "- Wall clock: not estimated; the master plan carries no time model.",
    );
  } else {
    lines.push("- Not available: the master plan carries no allocation.");
  }
  lines.push("", "## Critical path", "", ...criticalPath(plan), "", "## Phase 0 and completion", "");
  const phase0 = plan.tasks.filter((task) => task.type === "phase0");
  lines.push(
    phase0.length > 0 ? `- Phase 0: ${phase0.map((task) => `Task ${pad(task.number ?? 0)} (${task.id})`).join(", ")}` : "- Phase 0: none",
  );
  const completion = plan.tasks.find((task) => task.type === "completion");
  lines.push(completion ? `- Completion: Task ${pad(completion.number ?? 0)} (${completion.id}), wave ${String(completion.wave)}` : "- Completion: none", "");
  return lines.join("\n");
}

/** Longest dependency chain by task count; ties break on the lower task number. */
function criticalPath(plan: AssembledPlan): string[] {
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  const best = new Map<string, string[]>();
  for (const task of plan.tasks) {
    let chain: string[] = [];
    for (const dep of task.dependsOn) {
      const candidate = best.get(dep);
      if (candidate && candidate.length > chain.length) chain = candidate;
    }
    best.set(task.id, [...chain, task.id]);
  }
  let longest: string[] = [];
  for (const chain of best.values()) if (chain.length > longest.length) longest = chain;
  if (longest.length === 0) return ["- none"];
  return longest.map((id) => {
    const task = byId.get(id)!;
    return `1. Task ${pad(task.number ?? 0)} (${id}) ${task.title}`;
  });
}
