import type { FocusPathsPort } from "./brownfield-opening-controller.js";
import type { BrownfieldWorkItemDraft, BrownfieldWorkKind } from "./types.js";

export type VisionTriageDisposition =
  | "keep_verified"
  | "keep_with_defects"
  | "partial_complete"
  | "replace_rebuild"
  | "net_new";

export interface VisionReconcilerArea {
  readonly area_id: string;
  readonly disposition: VisionTriageDisposition;
  readonly fulfillment: "fulfilled" | "partial" | "missing" | "broken";
  readonly rationale: string;
  readonly affected_paths: readonly string[];
}

export interface VisionReconcilerWorkItem {
  readonly id: string;
  readonly title: string;
  readonly kind: BrownfieldWorkKind;
  readonly disposition: VisionTriageDisposition;
  readonly target_area_ids: readonly string[];
  readonly focus_paths: readonly string[];
  readonly summary: string;
}

export type VisionReconcilerOutput =
  | { readonly status: "blocked"; readonly reason?: string }
  | {
      readonly status: "ok";
      readonly reconciled_areas: readonly VisionReconcilerArea[];
      readonly work_items: readonly VisionReconcilerWorkItem[];
    };

export interface ExtractedVisionWork {
  readonly drafts: readonly BrownfieldWorkItemDraft[];
  readonly focusPaths: readonly string[];
  readonly skippedVerifiedAreaIds: readonly string[];
}

/**
 * F-SB-01: Extracts actionable work items from a validated `vision-reconciler@1` output,
 * skipping `keep_verified` items and resolving missing focus paths through `RequestDrivenFocusSelector`
 * (`FocusPathsPort`) rather than keyword regexes.
 */
export function extractWorkItemsFromVisionReconciler(
  reconciled: VisionReconcilerOutput,
  options: { readonly focus?: FocusPathsPort } = {},
): ExtractedVisionWork {
  if (reconciled.status === "blocked") {
    return { drafts: [], focusPaths: [], skippedVerifiedAreaIds: [] };
  }

  const skippedVerifiedAreaIds = reconciled.reconciled_areas
    .filter((area) => area.disposition === "keep_verified")
    .map((area) => area.area_id);

  const actionable = reconciled.work_items.filter((item) => item.disposition !== "keep_verified");
  const focusSet = new Set<string>();
  const drafts: BrownfieldWorkItemDraft[] = actionable.map((item, idx) => {
    const paths =
      item.focus_paths.length > 0
        ? item.focus_paths
        : options.focus
          ? options.focus.focusPathsFor(`${item.title} ${item.summary}`)
          : [];
    for (const p of paths) focusSet.add(p);
    return {
      ordinal: idx + 1,
      kind: item.kind,
      title: item.title,
      userPrompt: item.summary,
      recommendedOrder: idx + 1,
    };
  });

  return {
    drafts,
    focusPaths: [...focusSet],
    skippedVerifiedAreaIds,
  };
}
