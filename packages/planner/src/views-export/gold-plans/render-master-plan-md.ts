import type { AssembledPlan } from "./assemble.js";
import type { GoldPlanInput, GoldTask } from "./types.js";

const pad = (value: number): string => String(value).padStart(3, "0");
const MICRO_PER_USD = 1_000_000n;

type Allocation = NonNullable<GoldPlanInput["masterPlan"]>["allocation"];

/**
 * Waves, compiled tasks, crew, cost and the critical path, from the master plan and the numbered tasks.
 *
 * Every wave that has tasks lists its real task range and its compiled tasks. A wave with no compiled task
 * is shown as "projected". Money is printed only when the allocation is in usd (micro-USD); any other
 * currency is reported as "not estimated".
 */
export function renderMasterPlanMd(plan: AssembledPlan, master: GoldPlanInput["masterPlan"]): string {
  const waves = allWaves(plan, master);
  const lines = [
    "# Master Plan",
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
    const tasks = tasksOf(plan, wave);
    const features = tasks.length > 0 ? [...new Set(tasks.map((task) => task.featureId))] : featuresOfWave(master, wave);
    const label = wave === 0 ? "0 (Phase 0)" : isCompletionWave(wave, tasks, master) ? `${String(wave)} (completion)` : String(wave);
    const range = tasks.length > 0 ? taskRange(tasks) : "projected";
    lines.push(`| ${label} | ${features.join(", ")} | ${String(tasks.length)} | ${range} |`);
  }
  for (const wave of waves) {
    const tasks = tasksOf(plan, wave);
    const completion = isCompletionWave(wave, tasks, master);
    const heading = completion ? "## Completion Wave Compiled Tasks" : wave === 0 ? "## Wave 0 (Phase 0) Compiled Tasks" : `## Wave ${String(wave)} Compiled Tasks`;
    lines.push("", heading, "");
    if (tasks.length === 0) {
      const scheduled = featuresOfWave(master, wave);
      lines.push(
        scheduled.length === 0
          ? `- None: no feature is scheduled in Wave ${String(wave)}.`
          : `- Projected: ${scheduled.join(", ")} is scheduled here; no task is compiled for it yet.`,
      );
    } else {
      lines.push(...tasks.map(compiledTaskLine));
    }
  }
  lines.push("", "## Crew per wave", "", "| Wave | Crew (tasks by level) |", "| --- | --- |");
  for (const wave of waves) {
    const counts = new Map<string, number>();
    for (const task of tasksOf(plan, wave)) counts.set(task.level, (counts.get(task.level) ?? 0) + 1);
    const crew = [...counts].map(([level, count]) => `${String(count)} ${level}`).join(", ");
    lines.push(`| ${String(wave)} | ${crew.length > 0 ? crew : "projected"} |`);
  }
  lines.push("", "## Cost and wall clock", "");
  const allocation = master?.allocation;
  lines.push(...(allocation ? costLines(allocation) : ["- Not available: the master plan carries no allocation."]));
  const path = criticalPath(plan);
  lines.push("", "## Critical path", "", ...path.lines, "", "## Phase 0 and completion", "");
  const phase0 = plan.tasks.filter((task) => task.type === "phase0");
  lines.push(
    phase0.length > 0 ? `- Phase 0: ${phase0.map((task) => `Task ${pad(task.number ?? 0)} (${task.id})`).join(", ")}` : "- Phase 0: none",
  );
  const completion = plan.tasks.find((task) => task.type === "completion");
  lines.push(completion ? `- Completion: Task ${pad(completion.number ?? 0)} (${completion.id}), wave ${String(completion.wave)}` : "- Completion: none", "");
  return lines.join("\n");
}

/** Every wave the plan has: the task waves, the master plan's waves (possibly empty), Wave 1 and the completion wave. */
function allWaves(plan: AssembledPlan, master: GoldPlanInput["masterPlan"]): number[] {
  const known = [
    1,
    ...plan.tasks.map((task) => task.wave),
    ...(master?.waves ?? []).map((wave) => wave.index),
    ...(master ? [master.completionWave.index] : []),
  ];
  return [...new Set(known)].sort((a, b) => a - b);
}

function tasksOf(plan: AssembledPlan, wave: number): GoldTask[] {
  return plan.tasks.filter((task) => task.wave === wave);
}

function featuresOfWave(master: GoldPlanInput["masterPlan"], wave: number): string[] {
  return [...(master?.waves ?? []).filter((item) => item.index === wave).flatMap((item) => item.featureIds)];
}

/** A wave is the completion wave when the master plan says so, or when every task in it is a completion task. */
function isCompletionWave(wave: number, tasks: readonly GoldTask[], master: GoldPlanInput["masterPlan"]): boolean {
  if (master !== undefined && wave === master.completionWave.index) return true;
  return tasks.length > 0 && tasks.every((task) => task.type === "completion");
}

function taskRange(tasks: readonly GoldTask[]): string {
  const numbers = tasks.map((task) => task.number ?? 0);
  return `Task ${pad(Math.min(...numbers))}-${pad(Math.max(...numbers))}`;
}

function compiledTaskLine(task: GoldTask): string {
  return `- Task ${pad(task.number ?? 0)} (${task.id}) [${task.featureId}] (${task.level}): ${task.title}`;
}

/** `$12.34` from a micro-USD amount. */
function usd(microUsd: bigint): string {
  const dollars = microUsd / MICRO_PER_USD;
  const cents = (microUsd % MICRO_PER_USD) / 10_000n;
  return `$${dollars.toString()}.${cents.toString().padStart(2, "0")}`;
}

/** The allocation is money only in usd, whose amounts are micro-USD; allowance units are not money. */
function costLines(allocation: Allocation): string[] {
  const wall = "- Wall clock: not estimated; the master plan carries no time model.";
  if (allocation.currency !== "usd") {
    return [`- Budget: not estimated (the allocation is in ${allocation.currency} units, not money).`, wall];
  }
  return [`- Budget: ${usd(allocation.totalUnits)} (paperwork ${usd(allocation.paperworkUnits)}, build ${usd(allocation.buildUnits)}).`, wall];
}

/**
 * Longest dependency chain by task count, ties broken by the earlier task. A dependency cycle must not hang
 * the renderer: each task is visited once, the edge that closes a cycle is skipped, and the cycle is reported.
 */
function criticalPath(plan: AssembledPlan): { lines: string[] } {
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  const state = new Map<string, "open" | "done">();
  const best = new Map<string, string[]>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const visit = (id: string): string[] => {
    const known = best.get(id);
    if (known !== undefined) return known;
    state.set(id, "open");
    stack.push(id);
    let chain: string[] = [];
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      if (!byId.has(dep)) continue;
      if (state.get(dep) === "open") {
        if (cycles.length === 0) cycles.push([...stack.slice(stack.indexOf(dep)), dep]);
        continue;
      }
      const candidate = visit(dep);
      if (candidate.length > chain.length) chain = candidate;
    }
    stack.pop();
    state.set(id, "done");
    const result = [...chain, id];
    best.set(id, result);
    return result;
  };
  let longest: string[] = [];
  for (const task of plan.tasks) {
    const candidate = visit(task.id);
    if (candidate.length > longest.length) longest = candidate;
  }
  const lines: string[] = [];
  const cycle = cycles[0];
  if (cycle !== undefined) {
    lines.push(`- Dependency cycle: ${cycle.join(" -> ")}. The critical path skips the edge that closes it; fix the plan before building these tasks.`, "");
  }
  if (longest.length === 0) return { lines: [...lines, "- none"] };
  return {
    lines: [
      ...lines,
      ...longest.map((id, index) => {
        const task = byId.get(id);
        return `${String(index + 1)}. Task ${pad(task?.number ?? 0)} (${id}) ${task?.title ?? ""}`;
      }),
    ],
  };
}
