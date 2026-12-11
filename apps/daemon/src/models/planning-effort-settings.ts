import type { ReasoningEffort } from "@ef-harness/worker-loop";
import type { GatewayRole } from "./model-gateway.js";
import type { SettingsStore } from "./role-model-settings.js";

/**
 * How hard each planning stage thinks, chosen on the thinking selector next to the model in the EF composer. Stored in
 * global.db settings under `planning_effort` and read by the model gateway on every call, so a change applies to the
 * next call without a restart. A stage left out uses its built-in default (see defaultEffortForRole).
 */
export const PLANNING_EFFORT_SETTING = "planning_effort";

export const PLANNING_EFFORT_STAGES = ["architecture", "planning", "task"] as const;
export type PlanningEffortStage = (typeof PLANNING_EFFORT_STAGES)[number];

/** The levels the planning model really has (REASONING_EFFORTS): there is no "medium" to offer. */
export const PLANNING_EFFORT_LEVELS = ["off", "low", "high", "max"] as const satisfies readonly ReasoningEffort[];

const STAGE_OF_ROLE: Partial<Record<GatewayRole, PlanningEffortStage>> = {
  architect: "architecture",
  planner: "planning",
  featurePlanner: "planning",
  taskAuthor: "task",
};

/** Which stage of the selector a gateway role belongs to; undefined for roles the selector does not cover. */
export function planningStageOfRole(role: GatewayRole): PlanningEffortStage | undefined {
  return STAGE_OF_ROLE[role];
}

/** The role whose built-in default stands for a stage on the selector. */
export const REPRESENTATIVE_ROLE: Readonly<Record<PlanningEffortStage, GatewayRole>> = {
  architecture: "architect",
  planning: "featurePlanner",
  task: "taskAuthor",
};

export function readPlanningEffort(store: SettingsStore): Partial<Record<PlanningEffortStage, ReasoningEffort>> {
  const raw = store.getSetting(PLANNING_EFFORT_SETTING);
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  const out: Partial<Record<PlanningEffortStage, ReasoningEffort>> = {};
  if (!value || typeof value !== "object") return out;
  for (const stage of PLANNING_EFFORT_STAGES) {
    const level = (value as Record<string, unknown>)[stage];
    if ((PLANNING_EFFORT_LEVELS as readonly unknown[]).includes(level)) out[stage] = level as ReasoningEffort;
  }
  return out;
}

/**
 * `planning.effort.set {stage, effort}`: sets one stage and keeps the others. `effort: null` clears the stage back to its
 * default. An unknown stage or level is refused, and nothing is stored.
 */
export function writePlanningEffort(store: SettingsStore, input: unknown): Partial<Record<PlanningEffortStage, ReasoningEffort>> {
  const record = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const stage = record.stage;
  if (!(PLANNING_EFFORT_STAGES as readonly unknown[]).includes(stage)) throw new Error(`unknown stage: ${String(stage)}`);
  const effort = record.effort;
  if (effort !== null && !(PLANNING_EFFORT_LEVELS as readonly unknown[]).includes(effort)) {
    throw new Error(`effort must be one of ${PLANNING_EFFORT_LEVELS.join(", ")}`);
  }
  const next = readPlanningEffort(store);
  if (effort === null) delete next[stage as PlanningEffortStage];
  else next[stage as PlanningEffortStage] = effort as ReasoningEffort;
  store.setSetting(PLANNING_EFFORT_SETTING, JSON.stringify(next));
  return next;
}
