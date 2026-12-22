import { useEffect, useRef } from "react";
import { StatusPill } from "./StatusPill.js";
import { DASHBOARD_GROUPS, groupOf, pageTitle } from "./groups.js";
import type { CenterTabId, DaemonView } from "../shell/types.js";
import type { RunStatus } from "../shell/run-status.js";
import type { DashboardProjectRow } from "./types.js";

interface DashboardNavProps {
  readonly view: DaemonView;
  readonly activeTab: CenterTabId;
  readonly projects: readonly DashboardProjectRow[];
  readonly status: RunStatus;
  readonly badges: Readonly<Partial<Record<string, number>>>;
  readonly onSelectTab: (tab: CenterTabId) => void;
  readonly onOpenProject: (projectId: string) => void;
}

const BADGE_WORDS: Readonly<Record<string, string>> = { now: "waiting for you", build: "failed tasks" };

/** Arrow keys move along a row of tabs, as a tab list is expected to. */
function moveWithArrows(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  const next = tabs[(at + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]!;
  next.focus();
  next.click();
  event.preventDefault();
}

export function DashboardNav({ view, activeTab, projects, status, badges, onSelectTab, onOpenProject }: DashboardNavProps) {
  const group = groupOf(activeTab);
  const projectId = view.projectInfo?.projectId ?? view.project.id ?? "";
  const projectName = view.projectInfo?.title ?? view.project.name ?? "EF Harness";
  // The page last shown in each group, so going back to a group returns to it.
  const lastInGroup = useRef<Record<string, CenterTabId>>({});
  useEffect(() => {
    if (group) lastInGroup.current[group.id] = activeTab;
  }, [group, activeTab]);
  const open = projects.filter((row) => !row.archived || row.projectId === projectId);

  return (
    <header className="ef-dash-header" role="banner">
      <div className="ef-dash-crumb">
        {open.length > 0 ? (
          <select className="ef-input ef-dash-project" aria-label="Project" value={projectId} onChange={(event) => onOpenProject(event.target.value)}>
            {open.some((row) => row.projectId === projectId) ? null : <option value={projectId}>{projectName}</option>}
            {open.map((row) => (
              <option key={row.projectId} value={row.projectId}>{row.title}</option>
            ))}
          </select>
        ) : (
          <span className="ef-dash-project" title={projectName}>{projectName}</span>
        )}
        <button type="button" className="ef-link" aria-current={activeTab === "projects" ? "page" : undefined} onClick={() => onSelectTab("projects")}>
          See all
        </button>
      </div>

      <div className="ef-dash-tabs" role="tablist" aria-label="EF Center" onKeyDown={moveWithArrows}>
        {DASHBOARD_GROUPS.map((entry) => {
          const selected = group?.id === entry.id;
          const badge = badges[entry.id] ?? 0;
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              id={`ef-dash-group-${entry.id}`}
              aria-selected={selected}
              tabIndex={selected || (!group && entry.id === "now") ? 0 : -1}
              className="ef-dash-tab"
              onClick={() => onSelectTab(lastInGroup.current[entry.id] ?? entry.pages[0]!.id)}
            >
              <span>{entry.label}</span>
              {badge > 0 ? (
                <span className="ef-dash-tab-badge amber" aria-label={`${String(badge)} ${BADGE_WORDS[entry.id] ?? ""}`}>{badge}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      <select className="ef-input ef-dash-menu" aria-label="Page" value={activeTab} onChange={(event) => onSelectTab(event.target.value as CenterTabId)}>
        {DASHBOARD_GROUPS.map((entry) => (
          <optgroup key={entry.id} label={entry.label}>
            {entry.pages.flatMap((page) => [page.id, ...(page.also ?? [])]).map((id) => (
              <option key={id} value={id}>
                {pageTitle(id)}{(badges[entry.id] ?? 0) > 0 && id === entry.pages[0]!.id ? ` (${String(badges[entry.id])})` : ""}
              </option>
            ))}
          </optgroup>
        ))}
        <option value="projects">All projects</option>
      </select>

      <div className="ef-dash-header-right">
        <StatusPill status={status} />
      </div>

      {group && group.pages.length > 1 ? (
        <div className="ef-dash-subtabs" role="tablist" aria-label={`${group.label} pages`} onKeyDown={moveWithArrows}>
          {group.pages.map((page) => {
            const selected = page.id === activeTab || page.also?.includes(activeTab) === true;
            return (
              <button key={page.id} type="button" role="tab" id={`ef-dash-tab-${page.id}`} aria-selected={selected} tabIndex={selected ? 0 : -1} className="ef-dash-tab" onClick={() => onSelectTab(page.id)}>
                {page.label}
              </button>
            );
          })}
          {activeTab === "office" || activeTab === "swarm" ? (
            <span className="ef-seg-group" role="group" aria-label="Team view">
              <button type="button" className={`ef-seg-btn ${activeTab === "office" ? "active" : ""}`} aria-pressed={activeTab === "office"} onClick={() => onSelectTab("office")}>
                Office
              </button>
              <button type="button" className={`ef-seg-btn ${activeTab === "swarm" ? "active" : ""}`} aria-pressed={activeTab === "swarm"} onClick={() => onSelectTab("swarm")}>
                Reef
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
