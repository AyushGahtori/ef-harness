import type { DiscoveryState, ProjectStageId } from "../rpc.js";
import { PROJECT_STAGE_IDS } from "../rpc.js";

/**
 * The project stage picker's words. Each line says what the stage really changes in the daemon's discovery code
 * (packages/discovery/src/depth: ask thresholds, visible question cap, evidence checks; and the recommended answers of
 * the decision catalog, packages/planner/src/tag-detector/m2-stage-port.ts). Nothing here promises more than that code does.
 */

/** Harnessd's stage when a project has none stored yet (apps/daemon/src/discovery/discovery-controller.ts). */
export const DEFAULT_STAGE: ProjectStageId = "mvp";

const STAGE_NAMES: Readonly<Record<ProjectStageId, string>> = { prototype: "Prototype", mvp: "MVP", production: "Production" };

export interface StageChoice {
  readonly id: ProjectStageId;
  readonly label: string;
  /** One short line: what this stage asks and recommends. */
  readonly line: string;
}

const STAGE_LINES: Readonly<Record<ProjectStageId, string>> = {
  prototype: "Fewest questions and the lightest checks. Recommends no sign-in, no scheduled backup and no retention window.",
  mvp: "Asks the core decisions. Recommends a signed-in session, daily backups kept 30 days and data kept 30 days.",
  production: "Asks almost everything, with strict checks. Recommends a signed-in session, daily backups kept 90 days and data kept 90 days.",
};

export const STAGE_CHOICES: readonly StageChoice[] = PROJECT_STAGE_IDS.map((id) => ({ id, label: STAGE_NAMES[id], line: STAGE_LINES[id] }));

/** The "What this changes" line of the picker. */
export const STAGE_WHAT_CHANGES =
  "What this changes: the questions the team asks and the answers it recommends from now on. Answers you already gave stay. A stricter stage can reopen questions that were answered by default.";

/** The chip's text: the stage's name once harnessd reports it; the default stage, marked as a default, until then. */
export function stageChipLabel(discovery: Pick<DiscoveryState, "stageLabel"> | null | undefined): string {
  if (discovery) return `Stage: ${discovery.stageLabel}`;
  return `Stage: ${STAGE_NAMES[DEFAULT_STAGE]} (default)`;
}

export interface StageRow extends StageChoice {
  /** True for the stage the project has now; the picker shows it with a check mark. */
  readonly current: boolean;
}

/** The picker's rows, in order, with the current stage marked. `current` is null while harnessd has not reported one. */
export function stageRows(current: ProjectStageId | null | undefined): readonly StageRow[] {
  return STAGE_CHOICES.map((choice) => ({ ...choice, current: choice.id === current }));
}
