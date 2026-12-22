import { useEffect, useRef } from "react";
import { isCenterTabId, type CenterTabId } from "../shell/types.js";

const key = (projectId: string): string => `ef-center-tab:${projectId}`;

function read(projectId: string): CenterTabId | null {
  try {
    const saved = globalThis.localStorage?.getItem(key(projectId));
    return saved && isCenterTabId(saved) ? saved : null;
  } catch {
    return null;
  }
}

function write(projectId: string, tab: CenterTabId): void {
  try {
    globalThis.localStorage?.setItem(key(projectId), tab);
  } catch {
    // Storage can be switched off; the page then simply does not remember.
  }
}

/** Returns each project to the tab it was last left on. */
export function useRememberedTab(
  projectId: string,
  activeTab: CenterTabId,
  onSelectTab: (tab: CenterTabId) => void,
  notChosen?: { readonly current: boolean },
): void {
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!projectId) return;
    if (seen.current !== projectId) {
      const first = seen.current === null;
      seen.current = projectId;
      const saved = read(projectId);
      // On opening, only the default tab gives way: a panel opened on a named tab stays on it.
      if (saved && saved !== activeTab && (!first || activeTab === "now")) {
        onSelectTab(saved);
        return;
      }
    }
    // "All projects" belongs to no single project.
    // A tab the page opened by itself is not the user's choice.
    if (activeTab !== "projects" && !notChosen?.current) write(projectId, activeTab);
  }, [projectId, activeTab, onSelectTab, notChosen]);
}
