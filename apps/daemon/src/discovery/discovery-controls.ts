/**
 * Discovery controls the window's composer pills and the slash commands drive (Vision section 4): the project stage
 * (Prototype, MVP, Production), the autopilot state, and what "accept recommended" covers in the open batch.
 *
 * Nothing here decides anything itself. The stage is changed by `StageDepthController.switchStage` (the persisted stage
 * that every future recommendation reads). The autopilot state is the one `discovery.autopilot` saves. Accepting goes
 * through `discovery.acceptRecommended` in the controller, which keeps must-ask criteria open.
 */
import { isProjectStage, PROJECT_STAGES, STAGE_LABEL, type ProjectStage, type StageSwitchResult } from "@ef-harness/discovery";
import type { DiscoveryQuestionCard } from "@ef-harness/shared-contracts";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { readAutopilotState } from "./discovery-controller-support.js";
import { buildCatalogPack, readProjectLocalQuestions } from "./discovery-catalog.js";
import type { DepthRuntime } from "./discovery-depth-store.js";

/** What the discovery controls need from the controller. A structural port, so this file does not import the controller. */
export interface DiscoveryControlsPort {
  ensureProject(): Promise<ActiveProjectRuntime>;
  /** `threadId` scopes the user turns the must-ask floor reads (see the controller's buildDepthRuntime). */
  buildDepthRuntime(
    runtime: ActiveProjectRuntime,
    catalogData: ReturnType<typeof buildCatalogPack>,
    threadId: string | null,
  ): DepthRuntime;
  readActiveCard(): DiscoveryQuestionCard | null;
}

export interface DiscoveryControls {
  readonly stage: ProjectStage;
  readonly stageLabel: (typeof STAGE_LABEL)[ProjectStage];
  readonly stages: readonly ProjectStage[];
  readonly autopilot: {
    readonly enabled: boolean;
    readonly halted: boolean;
    readonly haltReason: string | null;
    readonly haltCriterionId: string | null;
    readonly badge: string | null;
    readonly remainingBlockers: number;
  };
  /** The batch the person is answering, or null when no question is open. */
  readonly batchId: string | null;
  /** Open questions in the current batch that are not must-ask: what "accept recommended" settles in it. */
  readonly recommendedOpen: number;
  /** Open must-ask questions in the current batch. Accept-all never settles these; they stay open. */
  readonly mustAskOpen: number;
  /** True when the full read failed and these are the default controls. */
  readonly degraded?: boolean;
}

/** The stage a project starts in before anyone picks one. Matches the discovery controller's default. */
export const DEFAULT_CONTROLS_STAGE: ProjectStage = "mvp";

/**
 * The controls a window shows when the full read cannot complete (a new folder whose project is not open yet, or a
 * catalog read that fails). The stage chip then reads the default stage instead of staying on "loading".
 */
export function defaultDiscoveryControls(): DiscoveryControls {
  return {
    stage: DEFAULT_CONTROLS_STAGE,
    stageLabel: STAGE_LABEL[DEFAULT_CONTROLS_STAGE],
    stages: PROJECT_STAGES,
    autopilot: { enabled: false, halted: false, haltReason: null, haltCriterionId: null, badge: null, remainingBlockers: 0 },
    batchId: null,
    recommendedOpen: 0,
    mustAskOpen: 0,
    degraded: true,
  };
}

/**
 * The stage choice and the controls read, for the window and `/stage`. A failing read returns the default controls
 * (marked `degraded`) rather than an error, so the window always has a stage to show.
 */
export async function readDiscoveryControls(
  port: DiscoveryControlsPort,
  threadId: string | null = null,
): Promise<DiscoveryControls> {
  try {
    return await readFullDiscoveryControls(port, threadId);
  } catch {
    return defaultDiscoveryControls();
  }
}

async function readFullDiscoveryControls(port: DiscoveryControlsPort, threadId: string | null): Promise<DiscoveryControls> {
  const runtime = await port.ensureProject();
  const catalogData = buildCatalogPack(runtime.discovery.repo.listDecisions(), readProjectLocalQuestions(runtime.stateDb));
  const depth = port.buildDepthRuntime(runtime, catalogData, threadId);
  const profile = depth.stages.profile();
  const autopilot = readAutopilotState(runtime.stateDb);
  const card = port.readActiveCard();
  const open = (card?.questions ?? []).filter((question) => question.status !== "settled");
  return {
    stage: profile.stage,
    stageLabel: STAGE_LABEL[profile.stage],
    stages: PROJECT_STAGES,
    autopilot: {
      enabled: autopilot.enabled,
      halted: autopilot.halted,
      haltReason: autopilot.haltReason ?? null,
      haltCriterionId: autopilot.haltCriterionId ?? null,
      badge: autopilot.badge ?? null,
      remainingBlockers: autopilot.remainingBlockers.length,
    },
    batchId: card?.batchId ?? null,
    recommendedOpen: open.filter((question) => question.mustAsk !== true).length,
    mustAskOpen: open.filter((question) => question.mustAsk === true).length,
  };
}

/**
 * `discovery.setStage {stage}`: persists the project stage. Criteria that the new stage asks about are reopened and
 * the change is written to the scope log, exactly as the discovery stage chip does. Setting the current stage is a no-op.
 */
export async function setDiscoveryStage(
  port: DiscoveryControlsPort,
  stage: unknown,
  threadId: string | null = null,
): Promise<StageSwitchResult & { readonly label: string }> {
  if (typeof stage !== "string" || !isProjectStage(stage)) {
    throw new Error(`stage must be one of ${PROJECT_STAGES.join(", ")}`);
  }
  const runtime = await port.ensureProject();
  const catalogData = buildCatalogPack(runtime.discovery.repo.listDecisions(), readProjectLocalQuestions(runtime.stateDb));
  const depth = port.buildDepthRuntime(runtime, catalogData, threadId);
  const result = depth.stages.switchStage(stage);
  return { ...result, label: STAGE_LABEL[result.stage] };
}
