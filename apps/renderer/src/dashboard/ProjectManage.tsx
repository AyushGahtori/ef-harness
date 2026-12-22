import { useState } from "react";
import { ActionButton } from "./ActionButton.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { control } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DashboardProjectRow } from "./types.js";
import type { DaemonView } from "../shell/types.js";

interface ProjectManageProps {
  readonly view: DaemonView;
  readonly project: DashboardProjectRow;
  readonly onCommand: (command: DashboardCommand) => void;
}

/** Folder, archive and removal for one project. Removal asks for the project's name. */
export function ProjectManage({ view, project, onCommand }: ProjectManageProps) {
  const [typed, setTyped] = useState("");
  const params = { projectId: project.projectId };
  const busy = project.building || project.planning;
  const matches = typed.trim() === project.title;
  return (
    <details className="ef-manage">
      <summary>Manage</summary>
      <div className="ef-setting">
        <ActionButton view={view} command={control("project.openFolder", params)} onCommand={onCommand}>Open folder</ActionButton>
        <ActionButton
          view={view}
          command={control(project.archived ? "project.unarchive" : "project.archive", params)}
          onCommand={onCommand}
          disabled={busy}
          title={busy ? "Available once this project has stopped" : ""}
        >
          {project.archived ? "Restore" : "Archive"}
        </ActionButton>
      </div>
      <div className="ef-setting">
        <label>
          <span>To remove it from EF, type its name: {project.title}</span>
          <input className="ef-input" value={typed} onChange={(event) => setTyped(event.target.value)} />
        </label>
        {matches && !busy ? (
          <ConfirmButton
            view={view}
            command={control("project.delete", params)}
            onCommand={onCommand}
            className="ef-btn danger"
            question={`Remove "${project.title}" from EF? Its plan and history in EF are deleted and cannot be brought back. The files in ${project.workspaceDir || "your project folder"} stay on disk.`}
            confirmLabel="Remove it"
          >
            Remove project
          </ConfirmButton>
        ) : (
          <button type="button" className="ef-btn" disabled title={busy ? "Available once this project has stopped" : "Type the name first"}>
            Remove project
          </button>
        )}
      </div>
    </details>
  );
}
