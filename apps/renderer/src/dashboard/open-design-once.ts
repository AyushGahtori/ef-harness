import { useEffect, useRef } from "react";
import type { CenterTabId } from "../shell/types.js";

const BEFORE_DESIGN: ReadonlySet<string> = new Set(["discovery", "spec_expansion", "research", "architecture"]);

/**
 * When the design appears while the user is waiting on Now, shows it on the Canvas, once per project.
 * Never when something waits for an answer. Returns true while the Canvas is open only because of this, so it is not
 * remembered as the user's own choice.
 */
export function useOpenDesignOnce(input: {
  readonly projectId: string;
  readonly hasDesign: boolean;
  readonly planning: boolean;
  readonly stage: string | null;
  readonly needsYou: boolean;
  readonly activeTab: CenterTabId;
  readonly onSelectTab: (tab: CenterTabId) => void;
}): { readonly current: boolean } {
  const { projectId, hasDesign, planning, stage, needsYou, activeTab, onSelectTab } = input;
  const waitingFor = useRef<string | null>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (activeTab !== "canvas") opened.current = false;
    if (!projectId) return;
    if (!hasDesign) {
      if (planning && (stage === null || BEFORE_DESIGN.has(stage))) waitingFor.current = projectId;
      return;
    }
    if (waitingFor.current !== projectId) return;
    waitingFor.current = null;
    if (activeTab !== "now" || needsYou) return;
    opened.current = true;
    onSelectTab("canvas");
  }, [projectId, hasDesign, planning, stage, needsYou, activeTab, onSelectTab]);
  return opened;
}
