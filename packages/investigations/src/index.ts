import * as localizationNamespace from "./localization/index.js";
import * as pipelineNamespace from "./pipeline/index.js";
import * as sweepGuardsNamespace from "./sweep-guards/index.js";
import * as sweepsNamespace from "./sweeps/index.js";

export const packageName = "@ef-harness/investigations" as const;
export const layer = 4 as const;

export function packageIdentity(): {
  readonly name: typeof packageName;
  readonly layer: typeof layer;
} {
  return { name: packageName, layer };
}

export {
  pipelineNamespace as pipeline,
  localizationNamespace as localization,
  sweepsNamespace as sweeps,
  sweepGuardsNamespace as sweepGuards,
};

export const investigationModules = {
  pipeline: pipelineNamespace,
  localization: localizationNamespace,
  sweeps: sweepsNamespace,
  "sweep-guards": sweepGuardsNamespace,
} as const;

export {
  MysteryBugInvestigationPipeline,
  SqliteInvestigationStore,
  BugIntakeSymptomAdapter,
  CompactCodeMapRouteAdapter,
  wireMysteryBugPipeline,
} from "./pipeline/index.js";
export {
  FlakeSafeGitBisector,
  DeltaDebuggingInputShrinker,
  SymptomPatchDetector,
} from "./localization/index.js";
