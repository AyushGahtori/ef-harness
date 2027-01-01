import { memo, useEffect, useState } from "react";
import { ActionButton } from "./ActionButton.js";
import { BudgetField } from "./BudgetField.js";
import { ThemeSelect } from "./ThemeSelect.js";
import { control, replyOf } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";

interface ModelsPanelProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
}

const STAGE_LABELS: Readonly<Record<string, string>> = {
  spec_expansion: "Writing the spec",
  research: "Research",
  architecture: "Architecture",
  planning: "Planning the tasks",
};

const ROLE_LABELS: Readonly<Record<string, string>> = {
  discoveryPrimary: "Discovery and questions",
  discoveryStrongerReviewer: "Second reviewer",
  architect: "Architect",
  featurePlanner: "Feature planner",
  taskAuthor: "Task writer",
  worker: "Coding workers",
  narrativeWriter: "Summaries",
};

export const ModelsPanel = memo(function ModelsPanel({ view, onCommand }: ModelsPanelProps) {
  const projectId = view.projectInfo?.projectId ?? "";
  const offline = view.link?.offline === true;
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [lastEffort, setLastEffort] = useState<DashboardCommand | null>(null);

  useEffect(() => {
    onCommand(control("models.roles.get"));
    onCommand(control("planning.effort.get"));
    onCommand("budget:refresh");
  }, [projectId, offline, onCommand]);

  const roles = replyOf(view, "models.roles.get");
  const effort = replyOf(view, "planning.effort.get");
  const chosen = (roles?.roles ?? {}) as Record<string, string>;
  const available = (roles?.available ?? []) as string[];
  const inUse = (view.models?.roles ?? {}) as Partial<Record<string, string>>;
  const stages = (effort?.stages ?? []) as { stage: string; effort: string; default: string }[];
  const levels = (effort?.levels ?? []) as string[];
  const known = [...new Set([...Object.values(inUse), ...Object.values(chosen)])].filter((name): name is string => Boolean(name));
  // Without a project there is nothing to report; a zero or a default limit would be made up.
  const budget = projectId && view.budget && view.budget.projectId === projectId ? view.budget : null;
  const effortNote = lastEffort ? view.actions?.[lastEffort] : undefined;

  return (
    <div className="ef-dash-panel" data-panel="models">
      <div className="ef-card">
        <h3 className="ef-section-title">Spending</h3>
        {projectId ? null : <p className="ef-muted-line">Open a project to see its spending and set limits.</p>}
        {projectId ? (
          <>
            <BudgetField view={view} onCommand={onCommand} label="Project limit" method="budget.setCap" current={budget ? budget.capMicroUsd || null : undefined} spent={budget?.spentMicroUsd} />
            <BudgetField view={view} onCommand={onCommand} label="Daily limit" method="budget.setDailyCap" current={budget ? (budget.dailyCapMicroUsd ?? null) : undefined} spent={budget?.dailySpentMicroUsd} />
          </>
        ) : null}
      </div>

      <div className="ef-card">
        <h3 className="ef-section-title">Model for each role</h3>
        <p className="ef-muted-line">A change is used from the next model call. Leave a box empty to let EF choose.</p>
        {roles === null ? (
          <div className="ef-muted-line">Not loaded.</div>
        ) : (
          available.map((role) => {
            const value = draft[role] ?? chosen[role] ?? "";
            return (
              <div className="ef-setting" key={role}>
                <label>
                  <span>
                    {ROLE_LABELS[role] ?? role}
                    {inUse[role] ? <span className="ef-muted-line"> · now {inUse[role]}</span> : null}
                  </span>
                  <input className="ef-input" list="ef-model-names" placeholder="EF chooses" value={value} onChange={(event) => setDraft({ ...draft, [role]: event.target.value })} />
                </label>
                <ActionButton
                  view={view}
                  command={control("models.roles.set", { roles: { ...chosen, [role]: value.trim() } })}
                  onCommand={onCommand}
                  disabled={value.trim() === (chosen[role] ?? "")}
                >
                  Save
                </ActionButton>
              </div>
            );
          })
        )}
        <datalist id="ef-model-names">{known.map((name) => <option key={name} value={name} />)}</datalist>
      </div>

      <div className="ef-card">
        <h3 className="ef-section-title">Thinking effort while planning</h3>
        <p className="ef-muted-line">More effort gives better plans and costs more. A change is used from the next model call.</p>
        {effort === null ? <div className="ef-muted-line">Not loaded.</div> : null}
        {stages.map((entry) => (
          <div className="ef-setting" key={entry.stage}>
            <label>
              <span>{STAGE_LABELS[entry.stage] ?? entry.stage.replace(/_/g, " ")}</span>
              <ThemeSelect
                value={entry.effort}
                disabled={offline}
                options={levels.map((level) => ({
                  value: level,
                  label: `${level}${level === entry.default ? " (default)" : ""}`,
                }))}
                onChange={(val) => {
                  const command = control("planning.effort.set", { stage: entry.stage, effort: val });
                  setLastEffort(command);
                  onCommand(command);
                }}
              />
            </label>
          </div>
        ))}
        {effortNote ? <div className={`ef-action-note ${effortNote.status}`} role="status">{effortNote.message}</div> : null}
      </div>

      <div className="ef-card">
        <h3 className="ef-section-title">Web look-up</h3>
        <div className="ef-setting">
          <label>
            <span>Look things up on the web while planning</span>
            <input
              type="checkbox"
              checked={effort?.webLookUp !== false}
              disabled={offline || effort === null}
              onChange={(event) => onCommand(control("planning.web.set", { on: event.target.checked }))}
            />
          </label>
        </div>
        <p className="ef-muted-line">
          Only the kind of product and common words for it are sent, never your own text. Your AI provider's search costs 1 cent each, at most 3
          each time, plus the model's tokens. If your AI has no web search, EF reads Wikipedia instead, at no search fee.
        </p>
      </div>
    </div>
  );
});
