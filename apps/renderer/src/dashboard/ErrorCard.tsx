import { useState } from "react";
import type { DashboardCommand } from "../shell/commands.js";
import type { CenterTabId, DaemonView } from "../shell/types.js";
import { ActionButton } from "./ActionButton.js";
import { errorInfo, type ErrorFix } from "./errors.js";
import { PlanningChoices } from "./RecoveryControls.js";
import { Creature } from "../ocean/Ocean.js";

interface ErrorCardProps {
  readonly view: DaemonView;
  readonly title: string;
  /** The backend's own words. Shown whole under Technical details. */
  readonly message: string;
  readonly onCommand: (command: DashboardCommand) => void;
  readonly onSelectTab: (tab: CenterTabId) => void;
}

export function ErrorCard({ view, title, message, onCommand, onSelectTab }: ErrorCardProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const info = errorInfo(message);
  const copy = () => {
    void navigator.clipboard?.writeText(`${title}\n${message}`).then(() => setCopied(true));
  };
  const target: Partial<Record<ErrorFix, CenterTabId>> = { connections: "connections", budget: "connections", board: "board" };
  return (
    <section className="ef-card ef-error-card" role="alert">
      <div className="ef-with-creature">
        <Creature mood="sad" hue={2} sign="failed" />
        <div>
          <h3 className="ef-error-title">
            <span aria-hidden="true">✗ </span>
            {title}
          </h3>
          <p>{info.plain}</p>
          <p className="ef-muted">What to do: {info.todo}</p>
        </div>
      </div>
      <div className="ef-row">
        {info.fixes.map(({ fix, label }) =>
          fix === "retry" ? (
            <ActionButton key={fix} view={view} command="plan-retry" onCommand={onCommand} className="ef-btn primary">
              {label}
            </ActionButton>
          ) : fix === "copy" ? null : (
            <button key={fix} type="button" className="ef-btn" onClick={() => onSelectTab(target[fix] ?? "connections")}>
              {label}
            </button>
          ),
        )}
        <button type="button" className="ef-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          Technical details {open ? "▴" : "▾"}
        </button>
        <button type="button" className="ef-btn" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {title === "Planning stopped" ? <PlanningChoices view={view} onCommand={onCommand} /> : null}
      {open ? <pre className="ef-error-details">{message}</pre> : null}
    </section>
  );
}
