import { useEffect, useState } from "react";
import { ActionButton } from "./ActionButton.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { control, replyOf } from "../shell/controls.js";
import { boardModel } from "./board-cards.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";

interface UndoCardProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** Merged features, and what undoing one would remove before anything is removed. */
export function UndoCard({ view, onCommand }: UndoCardProps) {
  const projectId = view.projectInfo?.projectId ?? "";
  const offline = view.link?.offline === true;
  const merged = boardModel(view).cards.filter((card) => card.lane === "Done").length;
  const [chosen, setChosen] = useState<string | null>(null);

  useEffect(() => setChosen(null), [projectId]);
  useEffect(() => onCommand(control("undo.list")), [projectId, offline, merged, onCommand]);

  const listing = replyOf(view, "undo.list");
  const features = (listing?.features ?? []) as { featureId: string; title: string; undoable: boolean; reason: string | null }[];
  const preview = replyOf(view, "undo.preview");
  const shown = preview !== null && preview.featureId === chosen ? preview : null;
  if (features.length === 0) return null;

  const dependents = shown ? (shown.hardDependents as unknown[]).length : 0;
  const files = shown ? list(shown.filesToRemove) : [];

  return (
    <section className="ef-card">
      <h3>Undo a feature</h3>
      <ul className="ef-check-list">
        {features.map((feature) => (
          <li key={feature.featureId}>
            {feature.title}
            {feature.undoable ? (
              <ActionButton
                view={view}
                command={control("undo.preview", { featureId: feature.featureId })}
                onCommand={(command) => {
                  setChosen(feature.featureId);
                  onCommand(command);
                }}
              >
                See what undo removes
              </ActionButton>
            ) : (
              <span className="ef-muted-line"> · cannot be undone: {feature.reason}</span>
            )}
            {shown && chosen === feature.featureId ? (
              <div>
                <p>{String(shown.plainEnglish ?? "")}</p>
                <p className="ef-muted-line">{files.length > 0 ? `Files removed: ${files.join(", ")}` : "No file is removed."}</p>
                <ConfirmButton
                  view={view}
                  command={control("undo.execute", { featureId: feature.featureId, confirmed: true, includeDependents: dependents > 0 })}
                  onCommand={onCommand}
                  question={`Undo "${feature.title}"${dependents > 0 ? ` together with ${String(dependents)} feature(s) that need it` : ""}? Its code is removed in a new commit.`}
                  confirmLabel="Undo it"
                >
                  {dependents > 0 ? "Undo together" : "Undo"}
                </ConfirmButton>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
