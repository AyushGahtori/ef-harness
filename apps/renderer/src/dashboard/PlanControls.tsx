import { useEffect, useState } from "react";
import { ActionButton } from "./ActionButton.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { ThemeSelect } from "./ThemeSelect.js";
import { control, replyOf } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";

interface PlanControlsProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
}

const LEVELS = ["L1", "L2", "L3"] as const;
const LEVEL_LABELS = { L1: "Simple tasks", L2: "Normal tasks", L3: "Hard tasks" } as const;
const EFFORTS = ["off", "low", "high", "max"] as const;
const STAGE_LABELS: Readonly<Record<string, string>> = {
  discovery: "Questions",
  spec_expansion: "Spec",
  research: "Research",
  architecture: "Architecture",
  planning: "Task plan",
  plan_preview: "Plan review",
  coding: "Build",
};

interface Crew {
  maxAgents?: number;
  levels?: Partial<Record<(typeof LEVELS)[number], { model?: string; effort?: string }>>;
}

/** Planning stopped on warnings: the owner has to decide, so this is never folded away. */
export function PlanWarnings({ view, onCommand }: PlanControlsProps) {
  const warnings = view.plan?.acceptWarnings ?? [];
  return warnings.length > 0 ? (
    <section className="ef-card" style={{ marginBottom: 14 }}>
      <h3 className="ef-section-title">Planning stopped on warnings ({warnings.length})</h3>
      <ul>{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
      <ConfirmButton
        view={view}
        command={control("plan.acceptWarnings")}
        onCommand={onCommand}
        question={`Go on to the plan review with ${String(warnings.length)} warning(s) left open? Planning is not run again.`}
        confirmLabel="Accept the warnings"
      >
        Accept and continue
      </ConfirmButton>
    </section>
  ) : null;
}

/** Who builds, and where to restart from. */
export function PlanControls({ view, onCommand }: PlanControlsProps) {
  const projectId = view.projectInfo?.projectId ?? "";
  const offline = view.link?.offline === true;
  const busy = view.work?.planning === true || view.work?.building === true;
  const [draft, setDraft] = useState<Crew | null>(null);
  const [from, setFrom] = useState("");

  useEffect(() => {
    onCommand(control("crew.get"));
    onCommand(control("resume.status"));
  }, [projectId, offline, busy, onCommand]);

  const saved = replyOf(view, "crew.get")?.crew as Crew | undefined;
  const crew = draft ?? saved ?? null;
  const resume = replyOf(view, "resume.status");
  const done = (resume?.completedStages ?? []) as string[];
  const next = typeof resume?.nextStage === "string" ? resume.nextStage : "";
  const stageName = (stage: string): string => STAGE_LABELS[stage] ?? stage;

  const choose = (level: (typeof LEVELS)[number], key: "model" | "effort", value: string): void => {
    const choice = { ...crew?.levels?.[level], [key]: value };
    if (value === "") delete choice[key];
    setDraft({ ...crew, levels: { ...crew?.levels, [level]: choice } });
  };

  return (
    <>
      <section className="ef-card" style={{ marginTop: 14 }}>
        <h3 className="ef-section-title">Who builds</h3>
        {crew === null ? (
          <div className="ef-muted-line">Not loaded.</div>
        ) : (
          <>
            <div className="ef-setting">
              <label>
                <span>Workers at once</span>
                <ThemeSelect
                  value={crew.maxAgents === undefined ? "" : String(crew.maxAgents)}
                  options={[
                    { value: "", label: "EF chooses" },
                    ...[1, 2, 3, 4, 5, 6, 7, 8].map((count) => ({ value: String(count), label: String(count) })),
                  ]}
                  onChange={(val) => {
                    const next = { ...crew };
                    delete next.maxAgents;
                    setDraft(val === "" ? next : { ...next, maxAgents: Number(val) });
                  }}
                />
              </label>
            </div>
            {LEVELS.map((level) => (
              <div className="ef-setting" key={level}>
                <label>
                  <span>{LEVEL_LABELS[level]}: model</span>
                  <input className="ef-input" placeholder="EF chooses" value={crew.levels?.[level]?.model ?? ""} onChange={(event) => choose(level, "model", event.target.value)} />
                </label>
                <label>
                  <span>{LEVEL_LABELS[level]}: thinking</span>
                  <ThemeSelect
                    value={crew.levels?.[level]?.effort ?? ""}
                    options={[
                      { value: "", label: "EF chooses" },
                      ...EFFORTS.map((effort) => ({ value: effort, label: effort })),
                    ]}
                    onChange={(val) => choose(level, "effort", val)}
                  />
                </label>
              </div>
            ))}
            <ActionButton view={view} command={control("crew.set", { crew })} onCommand={onCommand} disabled={draft === null} title={draft === null ? "Nothing changed yet" : ""}>
              Save crew
            </ActionButton>
          </>
        )}
      </section>

      <section className="ef-card" style={{ marginTop: 14 }}>
        <h3 className="ef-section-title">Restart from a stage</h3>
        {resume?.canResume !== true ? (
          <div className="ef-muted-line">{busy ? "Available once planning and building have stopped." : "There is nothing to restart yet."}</div>
        ) : (
          <>
            <p className="ef-muted-line">
              Finished: {done.length > 0 ? done.map(stageName).join(", ") : "nothing yet"}.{view.projectInfo?.phase === "complete" ? " The app is built." : ` Next: ${stageName(next)}.`}
            </p>
            <div className="ef-setting">
              {view.projectInfo?.phase === "complete" ? null : (
                <ActionButton view={view} command={control("resume.run")} onCommand={onCommand} disabled={busy} title={busy ? "Something is still running" : ""}>
                  Continue at {stageName(next)}
                </ActionButton>
              )}
              {done.length > 0 ? (
                <label>
                  <span>Or redo from</span>
                  <ThemeSelect
                    value={from}
                    options={[
                      { value: "", label: "Choose a stage" },
                      ...done.map((stage) => ({ value: stage, label: stageName(stage) })),
                    ]}
                    onChange={(val) => setFrom(val)}
                  />
                </label>
              ) : null}
              {from !== "" && done.includes(from) ? (
                <ConfirmButton
                  view={view}
                  command={control("resume.run", { fromStage: from })}
                  onCommand={onCommand}
                  question={`Redo from ${stageName(from)}? The saved results of that stage and every stage after it are thrown away and made again, which costs model calls.`}
                  confirmLabel="Redo"
                >
                  Redo from here
                </ConfirmButton>
              ) : null}
            </div>
          </>
        )}
      </section>

    </>
  );
}
