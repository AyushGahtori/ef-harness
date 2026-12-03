import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { renderDevResumeControls, type DevResumeSummary } from "../../src/shell/dev-resume-controls.js";
import type { ShellViewModel } from "../../src/shell/types.js";

function summary(patch: Partial<DevResumeSummary>): DevResumeSummary {
  return {
    enabled: true,
    canResume: true,
    interrupted: true,
    nextStage: "planning",
    label: "Planning (3/6 features cached — skips Architecture)",
    completedStages: ["spec_expansion", "research", "architecture"],
    cachedFeatureCount: 3,
    totalFeatureCount: 6,
    completedTaskCount: 0,
    totalTaskCount: 0,
    hasArchitectureDraftRepair: false,
    checkpointCorrupt: false,
    lastError: null,
    updatedAt: 1,
    ...patch,
  };
}

describe("dev resume controls", () => {
  it("renders the resume button and hides itself when the flag is off", () => {
    const html = renderToStaticMarkup(
      renderDevResumeControls({ devResume: summary({}) } as ShellViewModel) as ReactElement,
    );
    expect(html).toContain("[DEV] Resume → Planning (3/6 features cached — skips Architecture)");
    expect(html).toContain('data-command="dev-resume"');
    expect(renderDevResumeControls({ devResume: summary({ enabled: false }) } as ShellViewModel)).toBeNull();
  });
});
