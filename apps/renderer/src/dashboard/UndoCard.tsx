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

/** Feature id to the name the person knows it by, from the plan and the architecture. */
function featureNames(view: DaemonView): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  const nodes = (view.architecture as { nodes?: unknown } | null | undefined)?.nodes;
  for (const node of Array.isArray(nodes) ? (nodes as { id?: unknown; kind?: unknown; title?: unknown; label?: unknown }[]) : []) {
    const name = node.title ?? node.label;
    if (node.kind === "feature" && typeof node.id === "string" && typeof name === "string" && name) names.set(node.id, name);
  }
  for (const feature of view.plan?.features ?? []) if (feature.title && feature.title !== feature.id) names.set(feature.id, feature.title);
  return names;
}

/** The integrator may only know a feature by its id; then the plan's name for it, or the id made readable. */
function nameOf(feature: { featureId: string; title: string }, names: ReadonlyMap<string, string>): string {
  const known = names.get(feature.featureId);
  if (known) return known;
  if (feature.title && feature.title !== feature.featureId) return feature.title;
  const words = feature.featureId.replace(/^(F|f|feature)[-_:]/, "").replace(/[-_:]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : feature.featureId;
}

/** A sentence from the backend with its feature ids turned into names. */
function withNames(text: string, names: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [id, name] of [...names].sort((a, b) => b[0].length - a[0].length)) out = out.split(id).join(name);
  return out;
}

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
  const names = featureNames(view);

  return (
    <section className="ef-card">
      <h3>Undo a feature</h3>
      <ul className="ef-check-list">
        {features.map((feature) => (
          <li key={feature.featureId}>
            {nameOf(feature, names)}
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
              <span className="ef-muted-line"> · cannot be undone: {withNames(String(feature.reason ?? ""), names)}</span>
            )}
            {shown && chosen === feature.featureId ? (
              <div>
                <p>{withNames(String(shown.plainEnglish ?? ""), names)}</p>
                <p className="ef-muted-line">{files.length > 0 ? `Files removed: ${files.join(", ")}` : "No file is removed."}</p>
                <ConfirmButton
                  view={view}
                  command={control("undo.execute", { featureId: feature.featureId, confirmed: true, includeDependents: dependents > 0 })}
                  onCommand={onCommand}
                  question={`Undo "${nameOf(feature, names)}"${dependents > 0 ? ` together with ${String(dependents)} feature(s) that need it` : ""}? Its code is removed in a new commit.`}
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
