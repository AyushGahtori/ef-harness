/**
 * `undo.list` and `undo.preview` (Vision section 9, `/undo`). Both read the integrator's real undo inventory: the same
 * `FeatureUndoInventoryAnalyzer`, `SharedOwnershipTransferPlanner` and `UndoDataRetentionDialog` that `undo.execute` runs
 * before it asks for a confirmation. Neither call writes to the repository or the state database.
 */
import { FeatureUndoEngine } from "@ef-harness/integrator";

/** The engine's choice and result types; the integrator's root entry exports the engine but not these types. */
type UndoChoice = Parameters<FeatureUndoEngine["execute"]>[1];
type UndoResult = Awaited<ReturnType<FeatureUndoEngine["execute"]>>;

export interface UndoRpcPort {
  /** The project's folder: the repository the integrator reads. */
  readonly repo: string;
  /** The project's state database, where the feature graph lives. */
  readonly stateFile: string;
}

export interface UndoableFeature {
  readonly featureId: string;
  readonly title: string;
  readonly mergeSha: string;
  readonly nodeStatus: string;
  /** Undo can run only for a feature that landed on the integration branch and is still active. */
  readonly undoable: boolean;
  /** Why it cannot be undone, in plain words; null when it can. */
  readonly reason: string | null;
}

export interface UndoListing {
  readonly features: readonly UndoableFeature[];
}

/** Features that landed and are still active. Anything else is listed with the reason undo is not offered. */
export function listUndoableFeatures(port: UndoRpcPort): UndoListing {
  const engine = new FeatureUndoEngine({ repo: port.repo, stateFile: port.stateFile });
  try {
    const features = engine.graph.listFeatures().map((feature): UndoableFeature => {
      const reason = !feature.landed
        ? "not merged yet"
        : feature.nodeStatus !== "active"
          ? `already ${feature.nodeStatus}`
          : null;
      return {
        featureId: feature.featureId,
        title: feature.title,
        mergeSha: feature.mergeSha,
        nodeStatus: feature.nodeStatus,
        undoable: reason === null,
        reason,
      };
    });
    return { features };
  } finally {
    engine.close();
  }
}

/** True for a feature that was undone before: running it again would only get git's "nothing to commit". */
export function removedAlready(port: UndoRpcPort, featureId: string): boolean {
  return listUndoableFeatures(port).features.some((feature) => feature.featureId === featureId && feature.nodeStatus !== "active");
}

export interface UndoPreviewResult {
  readonly featureId: string;
  readonly title: string;
  /** Hard dependents: other features that use this one. The person chooses undo together, or cancel. */
  readonly hardDependents: readonly string[];
  readonly inFlight: boolean;
  readonly plainEnglish: string;
  /** Files and routes and tests that will be removed. */
  readonly filesToRemove: readonly string[];
  readonly routesToRemove: readonly string[];
  readonly testsToRemove: readonly string[];
  /** Pieces kept because other features still use them. */
  readonly sharedHelpers: readonly string[];
  readonly sharedTables: readonly string[];
  readonly transfers: readonly { readonly path: string; readonly fromFeatureId: string; readonly toFeatureId: string }[];
  readonly executionMode: string;
  readonly externalEffects: readonly string[];
  readonly dataOptions: readonly string[];
}

/** The undo preview for one feature, computed without changing anything. Throws for an unknown feature. */
export function previewFeatureUndo(port: UndoRpcPort, featureId: string): UndoPreviewResult {
  const engine = new FeatureUndoEngine({ repo: port.repo, stateFile: port.stateFile });
  try {
    const inventory = engine.analyzer.analyze(featureId);
    const transfers = engine.ownership.plan(inventory);
    const preview = engine.dialog.present(inventory, transfers);
    return {
      featureId,
      title: inventory.title,
      hardDependents: inventory.hardDependents,
      inFlight: inventory.inFlight,
      plainEnglish: preview.plainEnglish,
      filesToRemove: preview.filesToRemove,
      routesToRemove: preview.routesToRemove,
      testsToRemove: preview.testsToRemove,
      sharedHelpers: preview.sharedHelpers,
      sharedTables: preview.sharedTables,
      transfers: preview.transfers,
      executionMode: preview.executionMode,
      externalEffects: preview.externalEffects,
      dataOptions: preview.dataOptions,
    };
  } finally {
    engine.close();
  }
}

/**
 * The choice `undo.execute` gives the engine. `includeDependents` is "Undo together": the feature and the hard dependents
 * that use it are undone in one commit. Without it, an undo with hard dependents is blocked by the engine, never run.
 */
export function undoChoiceFor(request: { readonly apply: boolean; readonly includeDependents: boolean }): UndoChoice {
  return {
    apply: request.apply,
    dataHandling: "keep_dormant",
    ...(request.includeDependents ? { dependents: "undo_together" as const } : {}),
  };
}

export interface UndoExecuteOutcome {
  readonly ok: boolean;
  readonly undone: boolean;
  readonly reason?: string;
}

/**
 * Success only when the undo landed. A blocked undo (for example hard dependents without "undo together") and a feature
 * whose in-flight work was stopped instead are reported as not undone, with the engine's reason.
 */
export function undoOutcome(result: Pick<UndoResult, "landed" | "blockedReason">): UndoExecuteOutcome {
  if (result.landed) return { ok: true, undone: true };
  return { ok: false, undone: false, reason: result.blockedReason.length > 0 ? result.blockedReason : "nothing was removed" };
}
