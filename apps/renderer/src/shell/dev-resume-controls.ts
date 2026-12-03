import type { ReactNode } from "react";
import { h } from "./dom.js";
import type { ShellViewModel } from "./types.js";

export interface DevResumeSummary {
  readonly enabled: boolean;
  readonly canResume: boolean;
  readonly interrupted: boolean;
  readonly nextStage: string;
  readonly label: string;
  readonly completedStages: readonly string[];
  readonly cachedFeatureCount: number;
  readonly totalFeatureCount: number;
  readonly completedTaskCount: number;
  readonly totalTaskCount: number;
  readonly hasArchitectureDraftRepair: boolean;
  readonly checkpointCorrupt: boolean;
  readonly lastError: string | null;
  readonly updatedAt: number | null;
}

const STAGES = ["discovery", "spec_expansion", "research", "architecture", "planning", "coding"] as const;

export function parseDevResume(value: unknown): DevResumeSummary | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.enabled !== true && record.enabled !== false) return null;
  return {
    enabled: record.enabled === true,
    canResume: record.canResume === true,
    interrupted: record.interrupted === true,
    nextStage: typeof record.nextStage === "string" ? record.nextStage : "discovery",
    label: typeof record.label === "string" ? record.label : "Resume",
    completedStages: Array.isArray(record.completedStages)
      ? record.completedStages.filter((item): item is string => typeof item === "string")
      : [],
    cachedFeatureCount: typeof record.cachedFeatureCount === "number" ? record.cachedFeatureCount : 0,
    totalFeatureCount: typeof record.totalFeatureCount === "number" ? record.totalFeatureCount : 0,
    completedTaskCount: typeof record.completedTaskCount === "number" ? record.completedTaskCount : 0,
    totalTaskCount: typeof record.totalTaskCount === "number" ? record.totalTaskCount : 0,
    hasArchitectureDraftRepair: record.hasArchitectureDraftRepair === true,
    checkpointCorrupt: record.checkpointCorrupt === true,
    lastError: typeof record.lastError === "string" ? record.lastError : null,
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : null,
  };
}

export function renderDevResumeControls(model: ShellViewModel): ReactNode {
  const summary = model.devResume;
  if (!summary || summary.enabled !== true) return null;
  const skipped = summary.completedStages.length > 0 ? summary.completedStages.join(", ") : "none yet";
  const title = `Skips (0 tokens): ${skipped}. Resumes at ${summary.nextStage}.`;
  return h(
    "div",
    { "data-role": "dev-resume", "data-enabled": "true" },
    summary.canResume
      ? h(
          "button",
          {
            type: "button",
            "data-command": "dev-resume",
            "aria-label": `[DEV] Resume ${summary.label}`,
            title,
          },
          `[DEV] Resume → ${summary.label}`,
        )
      : null,
    h(
      "label",
      { "data-role": "dev-resume-stage" },
      "Resume from stage",
      h(
        "select",
        { "data-command": "dev-resume-stage", "aria-label": "Resume from stage" },
        ...STAGES.map((stage) => h("option", { value: stage }, stage.replaceAll("_", " "))),
      ),
    ),
    h(
      "button",
      { type: "button", "data-command": "dev-export-context", "aria-label": "Copy context bundle" },
      "Copy Context Bundle",
    ),
    h(
      "button",
      { type: "button", "data-command": "dev-clear-checkpoints", "aria-label": "Clear checkpoints" },
      "Clear Checkpoints",
    ),
  );
}

export function renderDevResumePill(model: ShellViewModel, running: boolean): ReactNode {
  const summary = model.devResume;
  if (!summary || summary.enabled !== true || summary.canResume !== true || running) return null;
  return h(
    "button",
    {
      type: "button",
      "data-command": "dev-resume",
      "data-role": "dev-resume-pill",
      "aria-label": `[DEV] Resume ${summary.label}`,
      title: `Skips ${summary.completedStages.join(", ") || "nothing"}`,
    },
    `[DEV] Resume`,
  );
}
