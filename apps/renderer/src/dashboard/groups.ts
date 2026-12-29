import type { CenterTabId } from "../shell/types.js";

export interface DashboardPage {
  readonly id: CenterTabId;
  readonly label: string;
  /** Other tab ids shown as views of this page. Old links to them keep working. */
  readonly also?: readonly CenterTabId[];
}

export interface DashboardGroup {
  readonly id: "now" | "plan" | "build" | "result" | "system";
  readonly label: string;
  readonly pages: readonly DashboardPage[];
}

/** Five groups instead of a row of every page. `projects` is reached from the project switcher. */
export const DASHBOARD_GROUPS: readonly DashboardGroup[] = [
  { id: "now", label: "Now", pages: [{ id: "now", label: "Now" }] },
  { id: "plan", label: "Plan", pages: [{ id: "spec-plan", label: "Spec & Plan" }, { id: "canvas", label: "Canvas" }, { id: "xray", label: "X-Ray" }] },
  // Reef (the live octopus crew) sits first in Build alongside Board and Office so it is never buried.
  { id: "build", label: "Build", pages: [{ id: "swarm", label: "Reef" }, { id: "board", label: "Board" }, { id: "office", label: "Office" }] },
  // The finished app's card comes first: "Result" opens on "Open my app", not on the developer's preview.
  { id: "result", label: "Result", pages: [{ id: "ship", label: "Your app" }, { id: "preview", label: "Preview" }, { id: "combination", label: "Combination" }] },
  { id: "system", label: "System", pages: [{ id: "connections", label: "Connections" }, { id: "diagnostics", label: "Diagnostics" }, { id: "models", label: "Models & Budget" }] },
];

export function groupOf(tab: CenterTabId): DashboardGroup | null {
  return DASHBOARD_GROUPS.find((group) => group.pages.some((page) => page.id === tab || page.also?.includes(tab) === true)) ?? null;
}

export function pageTitle(tab: CenterTabId): string {
  if (tab === "swarm") return "Octopus Reef";
  if (tab === "office") return "Office";
  if (tab === "projects") return "All projects";
  for (const group of DASHBOARD_GROUPS) {
    const page = group.pages.find((entry) => entry.id === tab);
    if (page) return page.label;
  }
  return tab;
}
