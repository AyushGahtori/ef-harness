import { useState, type ReactNode } from "react";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";
import { ActionButton } from "./ActionButton.js";

interface ConfirmButtonProps {
  readonly view: DaemonView;
  readonly command: DashboardCommand;
  readonly onCommand: (command: DashboardCommand) => void;
  readonly children: ReactNode;
  /** Exactly what happens if the user goes on. */
  readonly question: string;
  readonly confirmLabel: string;
  readonly className?: string;
}

/** An action that loses work or spends money: the first press asks, the second does it. */
export function ConfirmButton({ view, command, onCommand, children, question, confirmLabel, className }: ConfirmButtonProps) {
  const [asking, setAsking] = useState(false);
  if (!asking || view.actions?.[command]?.status === "working") {
    return (
      <ActionButton view={view} command={command} onCommand={() => setAsking(true)} {...(className ? { className } : {})}>
        {children}
      </ActionButton>
    );
  }
  return (
    <span className="ef-confirm" role="group" aria-label={question}>
      <span>{question}</span>
      <button
        type="button"
        className="ef-btn danger"
        onClick={() => {
          setAsking(false);
          onCommand(command);
        }}
      >
        {confirmLabel}
      </button>
      <button type="button" className="ef-btn" autoFocus onClick={() => setAsking(false)}>
        Cancel
      </button>
    </span>
  );
}
