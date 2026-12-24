import { memo, useEffect, useState } from "react";
import { ActionButton } from "./ActionButton.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { control, replyOf } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";

interface ModelsPanelProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
}

const ROLE_LABELS: Readonly<Record<string, string>> = {
  discoveryPrimary: "Discovery and questions",
  discoveryStrongerReviewer: "Second reviewer",
  architect: "Architect",
  featurePlanner: "Feature planner",
  taskAuthor: "Task writer",
  worker: "Coding workers",
  narrativeWriter: "Summaries",
};

const dollars = (microUsd: number | null | undefined): string =>
  typeof microUsd === "number" ? `$${(microUsd / 1_000_000).toFixed(2)}` : "—";

interface LimitProps extends ModelsPanelProps {
  readonly label: string;
  readonly current: number | null | undefined;
  readonly method: "budget.setCap" | "budget.setDailyCap";
}

/** One spend limit: what it is now, a new amount, and a question first when the new amount allows more spending. */
function Limit({ view, onCommand, label, current, method }: LimitProps) {
  const [text, setText] = useState("");
  const amount = Number(text);
  const valid = text.trim().length > 0 && Number.isFinite(amount) && amount > 0 && amount <= 1_000_000;
  const capMicroUsd = valid ? Math.round(amount * 1_000_000) : 0;
  const command = control(method, { capMicroUsd });
  return (
    <div className="ef-setting">
      <label>
        <span>{label}: {current === undefined ? "—" : current === null ? "none set" : dollars(current)}</span>
        <input className="ef-input" type="number" min="1" step="1" inputMode="decimal" placeholder="New amount in dollars" value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      {current != null && capMicroUsd > current ? (
        <ConfirmButton
          view={view}
          command={command}
          onCommand={onCommand}
          question={`Raise the ${label.toLowerCase()} from ${dollars(current)} to ${dollars(capMicroUsd)}? EF may then spend up to ${dollars(capMicroUsd)} on AI calls.`}
          confirmLabel="Raise it"
        >
          Save
        </ConfirmButton>
      ) : (
        <ActionButton view={view} command={command} onCommand={onCommand} disabled={!valid} title={valid ? "" : "Type an amount above zero"}>
          Save
        </ActionButton>
      )}
    </div>
  );
}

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
        <p className="ef-muted-line">
          This project: {budget ? `${dollars(budget.spentMicroUsd)} spent` : "—"}
          {budget?.dailySpentMicroUsd != null ? ` · all projects today: ${dollars(budget.dailySpentMicroUsd)}` : ""}
        </p>
        {projectId ? (
          <>
            <Limit view={view} onCommand={onCommand} label="Project limit" current={budget ? budget.capMicroUsd || null : undefined} method="budget.setCap" />
            <Limit view={view} onCommand={onCommand} label="Daily limit" current={budget ? (budget.dailyCapMicroUsd ?? null) : undefined} method="budget.setDailyCap" />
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
              <span>{entry.stage.replace(/_/g, " ")}</span>
              <select
                className="ef-input"
                value={entry.effort}
                disabled={offline}
                onChange={(event) => {
                  const command = control("planning.effort.set", { stage: entry.stage, effort: event.target.value });
                  setLastEffort(command);
                  onCommand(command);
                }}
              >
                {levels.map((level) => (
                  <option key={level} value={level}>{level}{level === entry.default ? " (default)" : ""}</option>
                ))}
              </select>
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
          Your AI provider's search gets only the kind of product and common words for it, never your own text. 1 cent per search, at most 3 each time,
          plus the model's tokens.
        </p>
      </div>
    </div>
  );
});
