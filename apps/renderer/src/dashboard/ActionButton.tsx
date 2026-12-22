import type { CSSProperties, ReactNode } from "react";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";

interface ActionButtonProps {
  readonly view: DaemonView;
  readonly command: DashboardCommand;
  readonly onCommand: (command: DashboardCommand) => void;
  readonly children: ReactNode;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly disabled?: boolean;
  readonly title?: string;
}

/** A button that shows how its own press went: working (no second press), then the backend's answer beside it. */
export function ActionButton({ view, command, onCommand, children, className, style, disabled, title }: ActionButtonProps) {
  const action = view.actions?.[command];
  const working = action?.status === "working";
  const offline = view.link?.offline === true;
  return (
    <span className="ef-action">
      <button
        type="button"
        className={className ?? "ef-btn"}
        {...(style ? { style } : {})}
        {...(offline ? { title: "Not connected" } : title ? { title } : {})}
        disabled={working || offline || disabled === true}
        aria-busy={working}
        data-command={command}
        onClick={() => onCommand(command)}
      >
        {working ? action.message : children}
      </button>
      {action && !working ? (
        <span className={`ef-action-note ${action.status}`} role={action.status === "failed" ? "alert" : "status"}>
          {action.message}
        </span>
      ) : null}
    </span>
  );
}
