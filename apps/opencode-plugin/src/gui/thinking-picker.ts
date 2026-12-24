/**
 * The words and rows of the planning thinking selector (the chip next to the model in the EF composer). Pure: the
 * daemon's `planning.effort.get` answer goes in, labels and rows come out. The levels are the ones the planning model
 * really has (off, low, high, max); nothing here invents a level.
 */

export type PlanningStageId = "architecture" | "planning" | "task";

export interface PlanningStageView {
  readonly stage: PlanningStageId;
  readonly label: string;
  readonly short: string;
  readonly line: string;
  /** The level in use now: the chosen one, or the built-in default. */
  readonly effort: string;
  readonly default: string;
}

export interface PlanningEffortView {
  readonly levels: readonly string[];
  readonly stages: readonly PlanningStageView[];
  /** "Look things up on the web while planning". */
  readonly webLookUp: boolean;
}

const STAGES: Readonly<Record<PlanningStageId, { label: string; short: string; line: string }>> = {
  architecture: { label: "Architecture", short: "Arch", line: "Picks the stack, splits the product into features and defines how they connect." },
  planning: { label: "Planning", short: "Plan", line: "Designs the tasks of each feature and checks the plan for gaps." },
  task: { label: "Task", short: "Task", line: "Writes the detailed instruction page for each task." },
};

const LEVEL_LABELS: Readonly<Record<string, string>> = { off: "Off", low: "Low", high: "High", max: "Max" };

export const THINKING_HELP = "Higher effort means more thorough planning, but it takes longer and costs more.";

export function levelLabel(level: string): string {
  return LEVEL_LABELS[level] ?? level;
}

/** Reads the daemon's answer. Anything that is not the expected shape gives null, so the chip stays hidden or shows its default. */
export function readPlanningEffort(answer: unknown): PlanningEffortView | null {
  if (typeof answer !== "object" || answer === null) return null;
  const body = answer as { levels?: unknown; stages?: unknown };
  if (!Array.isArray(body.levels) || !Array.isArray(body.stages)) return null;
  const levels = body.levels.filter((level): level is string => typeof level === "string");
  const stages: PlanningStageView[] = [];
  for (const row of body.stages) {
    if (typeof row !== "object" || row === null) continue;
    const { stage, effort, default: fallback } = row as Record<string, unknown>;
    if ((stage !== "architecture" && stage !== "planning" && stage !== "task") || typeof effort !== "string") continue;
    stages.push({ stage, ...STAGES[stage], effort, default: typeof fallback === "string" ? fallback : effort });
  }
  return stages.length === 3 && levels.length > 0 ? { levels, stages, webLookUp: (answer as { webLookUp?: unknown }).webLookUp !== false } : null;
}

/** The chip's text, for example "Thinking: Arch Max · Plan Max · Task High". */
export function thinkingChipLabel(view: PlanningEffortView | null): string {
  if (view === null) return "Thinking";
  return `Thinking: ${view.stages.map((row) => `${row.short} ${levelLabel(row.effort)}`).join(" · ")}`;
}

export interface LevelRow {
  readonly level: string;
  readonly label: string;
  readonly current: boolean;
  readonly isDefault: boolean;
}

/** The levels of one stage, in order, with the one in use checked and the built-in default marked. */
export function levelRows(stage: PlanningStageView, levels: readonly string[]): readonly LevelRow[] {
  return levels.map((level) => ({ level, label: levelLabel(level), current: level === stage.effort, isDefault: level === stage.default }));
}
