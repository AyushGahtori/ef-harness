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
  const arch = view.architecture as { revision?: { nodes?: unknown }; nodes?: unknown } | null | undefined;
  const nodes = arch?.revision?.nodes ?? arch?.nodes;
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
  // A generated id (a hash or a bare number) says nothing to anyone, so it is not shown.
  if (!words || /^(\d+|(?=[a-f ]*\d)[0-9a-f ]{8,})$/i.test(words)) return "A feature without a name";
  return words[0]!.toUpperCase() + words.slice(1);
}

/** A sentence from the backend with its feature ids turned into names. */
function withNames(text: string, names: ReadonlyMap<string, string>): string {
  if (names.size === 0) return text;
  const ids = [...names.keys()].sort((a, b) => b.length - a.length).map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // Whole ids only, in one pass: a file path that happens to contain an id stays as it is.
  const whole = new RegExp(`(?<![\\w/.-])(${ids.join("|")})(?![\\w-]|[/.]\\w)`, "g");
  return text.replace(whole, (id) => names.get(id) ?? id);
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

  const dependents = shown ? list(shown.hardDependents).length : 0;
  const files = shown ? list(shown.filesToRemove) : [];
  const names = new Map(featureNames(view));
  // Every listed or dependent feature gets a name too, so the backend's sentences never show an id.
  for (const feature of features) names.set(feature.featureId, nameOf(feature, names));
  for (const id of shown ? list(shown.hardDependents) : []) names.set(id, nameOf({ featureId: id, title: id }, names));
  // The backend's first line is "Undo <id> <title>", which would say the name twice.
  const explanation = shown
    ? withNames(String(shown.plainEnglish ?? "").replace(/^Undo [^\n]*/, () => `Undo ${names.get(String(shown.featureId)) ?? "this feature"}`), names)
    : "";

  const undoable = features.filter((feature) => feature.undoable);
  const locked = features.filter((feature) => !feature.undoable);

  return (
    <section className="ef-card ef-undo-card">
      <div className="ef-card-head-row">
        <h3>Undo a feature</h3>
        <span className="ef-muted-line">
          {undoable.length > 0 ? `${String(undoable.length)} merged` : `${String(locked.length)} not merged yet`}
        </span>
      </div>

      {undoable.length > 0 ? (
        <ul className="ef-undo-list">
          {undoable.map((feature) => (
            <li key={feature.featureId} className="ef-undo-item">
              <div className="ef-undo-item-row">
                <span className="ef-undo-name">{names.get(feature.featureId)}</span>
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
              </div>
              {shown && chosen === feature.featureId ? (
                <div className="ef-undo-preview">
                  <p style={{ whiteSpace: "pre-line", margin: "0 0 6px" }}>{explanation}</p>
                  <p className="ef-muted-line">{files.length > 0 ? `Files removed: ${files.join(", ")}` : "No file is removed."}</p>
                  <ConfirmButton
                    view={view}
                    command={control("undo.execute", { featureId: feature.featureId, confirmed: true, includeDependents: dependents > 0 })}
                    onCommand={onCommand}
                    question={`Undo "${names.get(feature.featureId) ?? "this feature"}"${dependents > 0 ? ` together with ${String(dependents)} feature(s) that need it` : ""}? Its code is removed in a new commit.`}
                    confirmLabel="Undo it"
                  >
                    {dependents > 0 ? "Undo together" : "Undo"}
                  </ConfirmButton>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {locked.length > 0 ? (
        <details className="ef-undo-locked">
          <summary>
            {locked.length === 1 ? "1 feature cannot be undone yet" : `${String(locked.length)} features cannot be undone yet`}
          </summary>
          <ul className="ef-undo-locked-list">
            {locked.map((feature) => (
              <li key={feature.featureId}>
                <span className="ef-undo-name">{names.get(feature.featureId)}</span>
                <span className="ef-muted-line">{withNames(String(feature.reason ?? "not merged yet"), names)}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
