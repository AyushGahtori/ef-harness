/**
 * What the pipeline is doing right now, in plain English. Stages report each real step through a sink; the orchestrator
 * stamps the project and work item and emits `pipeline.activity` (broadcast only, never stored).
 */

export type PipelineActivityStage = "spec_expansion" | "research" | "architecture" | "planning";
export type PipelineActivityKind = "step" | "file" | "feature" | "task" | "check";

export interface PipelineActivity {
  readonly stage: PipelineActivityStage;
  readonly kind: PipelineActivityKind;
  readonly text: string;
  readonly status?: "started" | "done" | "failed";
  /** Project-relative file path, for kind "file". */
  readonly path?: string;
  /** 1-based position, with `total`. */
  readonly index?: number;
  readonly total?: number;
}

export type PipelineActivitySink = (activity: PipelineActivity) => void;

export const ACTIVITY_TEXT_MAX = 160;

/** One line of plain text: whitespace collapsed, clamped to the line limit. */
export function activityText(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= ACTIVITY_TEXT_MAX ? flat : `${flat.slice(0, ACTIVITY_TEXT_MAX - 3)}...`;
}

/** A section or diagram slug as words: "auth-security" reads "auth security". */
export function humanizeSlug(slug: string): string {
  return slug.replace(/^flow-/, "flow ").replace(/[-_]+/g, " ").trim();
}
