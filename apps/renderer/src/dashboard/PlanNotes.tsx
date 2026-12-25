// What the owner asked to change while planning, and what EF read out of their own text.
import { useState } from "react";
import { ActionButton } from "./ActionButton.js";
import { PlanProduct } from "./PlanProduct.js";
import { control } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";

interface Props {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
}

type Taken = NonNullable<NonNullable<DaemonView["discovery"]>["takenFromText"]>[number];

function TakenAnswer({ view, onCommand, item }: Props & { readonly item: Taken }) {
  const [editing, setEditing] = useState(false);
  const [answer, setAnswer] = useState("");
  const text = answer.trim();
  return (
    <li data-taken={item.criterionId}>
      <div className="ef-note-row">
        <span className="ef-note-text">
          <strong>{item.criterionLabel}:</strong> {item.value}
        </span>
        {editing ? null : (
          <button type="button" className="ef-btn" aria-label={`Change ${item.criterionLabel}`} onClick={() => setEditing(true)}>
            Change
          </button>
        )}
      </div>
      <details className="ef-note-quote">
        <summary>From {item.from}: show the words</summary>
        <blockquote>{item.quote}</blockquote>
      </details>
      {editing ? (
        <div className="ef-setting">
          <label>
            <span className="ef-sr-only">New answer for {item.criterionLabel}</span>
            <input className="ef-input" autoFocus value={answer} maxLength={4000} placeholder="Type your answer" onChange={(event) => setAnswer(event.target.value)} />
          </label>
          <ActionButton
            view={view}
            command={control("discovery.answer", { questionId: item.criterionId, freeText: text })}
            onCommand={onCommand}
            className="ef-btn primary-emerald"
            disabled={text.length === 0}
          >
            Save answer
          </ActionButton>
          <button type="button" className="ef-btn" onClick={() => setEditing(false)}>
            Cancel
          </button>
        </div>
      ) : null}
    </li>
  );
}

export function PlanNotes({ view, onCommand }: Props) {
  return (
    <>
      <PlanProduct view={view} />
      <OwnerNotes view={view} onCommand={onCommand} />
    </>
  );
}

export function OwnerNotes({ view, onCommand }: Props) {
  const changes = view.discovery?.planChanges ?? [];
  const taken = view.discovery?.takenFromText ?? [];
  return (
    <>
      {changes.length > 0 ? (
        <section className="ef-card ef-notes" aria-label="Your changes to the plan">
          <h3 className="ef-section-title">Your changes to the plan</h3>
          <ul>
            {changes.map((change) => (
              <li key={change.id} className="ef-note-row">
                <span className="ef-note-text">{change.text}</span>
                <span className={`ef-pill-badge ${change.state === "used" ? "emerald" : "amber"}`}>{change.state}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {taken.length > 0 ? (
        <section className="ef-card ef-notes" aria-label="Taken from your text">
          <h3 className="ef-section-title">Taken from your text</h3>
          <ul>
            {taken.map((item) => (
              <TakenAnswer key={item.decisionId} view={view} onCommand={onCommand} item={item} />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
