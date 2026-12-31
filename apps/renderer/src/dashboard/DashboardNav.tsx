import { useEffect, useRef } from "react";
import { StatusPill } from "./StatusPill.js";
import { ThemeSelect, type ThemeSelectOption } from "./ThemeSelect.js";
import { DASHBOARD_GROUPS, groupOf, pageTitle, type DashboardGroup } from "./groups.js";
import {
  BoardIcon,
  BuildIcon,
  CanvasIcon,
  ConnectionsIcon,
  FolderGridIcon,
  NowIcon,
  OctopusBadge,
  OfficeIcon,
  PlanIcon,
  ResultIcon,
  SystemIcon,
} from "./Icons.js";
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

function GroupIcon({ id }: { readonly id: DashboardGroup["id"] }) {
  switch (id) {
    case "now":
      return <NowIcon size={14} />;
    case "plan":
      return <PlanIcon size={14} />;
    case "build":
      return <BuildIcon size={14} />;
    case "result":
      return <ResultIcon size={14} />;
    case "system":
      return <SystemIcon size={14} />;
  }
}

function PageIcon({ id }: { readonly id: CenterTabId }) {
  switch (id) {
    case "swarm":
      return <OctopusBadge size={15} variant="octopus" color="#2bb3a3" seed="reef-nav" />;
    case "office":
      return <OfficeIcon size={14} />;
    case "board":
      return <BoardIcon size={14} />;
    case "canvas":
      return <CanvasIcon size={14} />;
    case "spec-plan":
      return <PlanIcon size={14} />;
    case "ship":
      return <ResultIcon size={14} />;
    case "connections":
      return <ConnectionsIcon size={14} />;
    default:
      return null;
  }
}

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
  const isReefActive = activeTab === "swarm";
  const isWorking = status.key === "building" || status.key === "planning" || status.key === "checking" || status.key === "thinking";

  return (
    <header className="ef-dash-header" role="banner">
      <div className="ef-dash-crumb">
        <button
          type="button"
          className="ef-dash-logo"
          title="EF Center home"
          aria-label="EF Center home"
          onClick={() => onSelectTab("now")}
        >
          <OctopusBadge size={17} variant="head" color="#2bb3a3" seed="ef-brand" />
        </button>
        {open.length > 0 ? (
          <ThemeSelect
            className="ef-dash-project"
            size="sm"
            aria-label="Project"
            value={projectId}
            options={[
              ...(open.some((row) => row.projectId === projectId) ? [] : [{ value: projectId, label: projectName }]),
              ...open.map((row) => ({ value: row.projectId, label: row.title })),
            ]}
            onChange={(val) => onOpenProject(val)}
          />
        ) : (
          <span className="ef-dash-project" title={projectName}>{projectName}</span>
        )}
        <button
          type="button"
          className={`ef-dash-all-btn ${activeTab === "projects" ? "active" : ""}`}
          aria-current={activeTab === "projects" ? "page" : undefined}
          onClick={() => onSelectTab("projects")}
        >
          <FolderGridIcon size={13} />
          <span>See all</span>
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
              <span className="ef-dash-tab-ico"><GroupIcon id={entry.id} /></span>
              <span>{entry.label}</span>
              {badge > 0 ? (
                <span className="ef-dash-tab-badge amber" aria-label={`${String(badge)} ${BADGE_WORDS[entry.id] ?? ""}`}>{badge}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      <ThemeSelect
        className="ef-dash-menu"
        size="sm"
        aria-label="Page"
        value={activeTab}
        options={[
          ...DASHBOARD_GROUPS.flatMap<ThemeSelectOption>((entry) =>
            entry.pages.flatMap((page) => [page.id, ...(page.also ?? [])]).map((id) => ({
              value: id,
              group: entry.label,
              label: `${pageTitle(id)}${(badges[entry.id] ?? 0) > 0 && id === entry.pages[0]!.id ? ` (${String(badges[entry.id])})` : ""}`,
            })),
          ),
          { value: "projects", label: "All projects" },
        ]}
        onChange={(val) => onSelectTab(val as CenterTabId)}
      />

      <div className="ef-dash-header-right">
        {group?.id === "build" ? null : <button
          type="button"
          className={`ef-reef-shortcut ${isReefActive ? "active" : ""} ${isWorking ? "is-working" : ""}`}
          aria-pressed={isReefActive}
          title="Watch the octopus crew working live in the Reef"
          onClick={() => onSelectTab("swarm")}
        >
          <OctopusBadge size={16} variant="octopus" color={isReefActive ? "#5eead4" : "#2bb3a3"} seed="reef-cta" />
          <span>Reef</span>
        </button>}
        <StatusPill status={status} />
      </div>

      {group && group.pages.length > 1 ? (
        <div className="ef-dash-subtabs" role="tablist" aria-label={`${group.label} pages`} onKeyDown={moveWithArrows}>
          {group.pages.map((page) => {
            const selected = page.id === activeTab || page.also?.includes(activeTab) === true;
            const icon = <PageIcon id={page.id} />;
            return (
              <button key={page.id} type="button" role="tab" id={`ef-dash-tab-${page.id}`} aria-selected={selected} tabIndex={selected ? 0 : -1} className="ef-dash-tab" onClick={() => onSelectTab(page.id)}>
                {icon}
                <span>{page.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </header>
  );
}
