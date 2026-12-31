import { useEffect, useState, type CSSProperties } from "react";
import { ActionButton } from "./ActionButton.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { ThemeSelect } from "./ThemeSelect.js";
import { control, replyOf } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";
import { START_CONSENT } from "../shell/start-consent.js";
import { BUILD_LATER } from "../shell/run-status.js";

interface Props {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
}

/** The features of the design on screen: what "Leave it out" can name. */
export function designFeatures(view: DaemonView): readonly { readonly id: string; readonly title: string }[] {
  const nodes = (view.architecture as { revision?: { nodes?: unknown } } | null | undefined)?.revision?.nodes;
  return (Array.isArray(nodes) ? (nodes as readonly Record<string, unknown>[]) : [])
    .filter((node) => node?.kind === "feature" && typeof node.id === "string" && typeof node.title === "string")
    .map((node) => ({ id: String(node.id), title: String(node.title) }));
}

/** Ways past a planning failure besides Retry: another model, or planning without one feature. */
export function PlanningChoices({ view, onCommand }: Props) {
  const features = designFeatures(view);
  const [chosen, setChosen] = useState("");
  const feature = features.find((entry) => entry.id === chosen);
  return (
    <div className="ef-setting" data-planning-choices="true">
      <ActionButton view={view} command={control("plan.changeModel")} onCommand={onCommand}>
        Try another model
      </ActionButton>
      <ActionButton view={view} command={control("plan.changeModel", { always: true })} onCommand={onCommand}>
        Always switch when this happens
      </ActionButton>
      {features.length > 1 ? (
        <label>
          <span>Or plan without one feature</span>
          <ThemeSelect
            value={chosen}
            options={[
              { value: "", label: "Choose a feature" },
              ...features.map((entry) => ({ value: entry.id, label: entry.title })),
            ]}
            onChange={(val) => setChosen(val)}
          />
        </label>
      ) : null}
      {feature ? (
        <ConfirmButton
          view={view}
          command={control("plan.leaveOutFeature", { featureId: feature.id })}
          onCommand={onCommand}
          question={`Plan the app without "${feature.title}"? It is not built unless you ask for it again.`}
          confirmLabel="Leave it out"
        >
          Leave it out
        </ConfirmButton>
      ) : null}
    </div>
  );
}

export function StopPlanningButton({ view, onCommand }: Props) {
  if (view.work?.planning !== true) return null;
  return (
    <ConfirmButton
      view={view}
      command={control("pipeline.stop")}
      onCommand={onCommand}
      question="Stop planning? Finished steps are kept, and Retry goes on from them."
      confirmLabel="Stop planning"
    >
      Stop planning
    </ConfirmButton>
  );
}

/** The saved plan's internal state, in words a person can use. */
const PLAN_STATES: Readonly<Record<string, string>> = {
  "plan reopen discovery": "questions reopened",
  "plan running": "planning under way",
  "plan rejected": "planning had failed",
  "plan idle": "no plan yet",
};
export const versionText = (description: string): string =>
  description.replace(/plan (reopen discovery|running|rejected|idle)/, (state) => PLAN_STATES[state] ?? state);

/** Saved copies of the project's records, newest first, each with a confirmed restore. */
export function EarlierVersions({ view, onCommand }: Props) {
  const projectId = view.projectInfo?.projectId ?? "";
  const offline = view.link?.offline === true;
  const busy = view.work?.planning === true || view.work?.building === true;
  useEffect(() => {
    if (projectId && !offline) onCommand(control("backups.list"));
  }, [projectId, offline, busy, onCommand]);
  const versions = (replyOf(view, "backups.list")?.versions ?? []) as readonly { id: string; description: string; hasPlanFiles: boolean }[];
  return (
    <section className="ef-card" style={{ marginTop: 14 }}>
      <h3 className="ef-section-title">Earlier versions</h3>
      {versions.length === 0 ? <div className="ef-muted-line">No saved copy yet. EF saves one before a build or a new plan.</div> : null}
      {versions.map((version) => (
        <div className="ef-version" key={version.id}>
          <span>{versionText(version.description)}</span>
          <ConfirmButton
            view={view}
            command={control("backups.restore", { id: version.id })}
            onCommand={onCommand}
            question={`Go back to "${versionText(version.description)}"? EF's plan and history become what they were then${version.hasPlanFiles ? ", and the plan files are written over" : ""}. Your code is not changed. The present state is saved first.`}
            confirmLabel="Restore"
          >
            Restore
          </ConfirmButton>
        </div>
      ))}
    </section>
  );
}

/** A newer EF wrote the project's data, so it cannot open here: offer the copies this EF can read. */
export function NewerDataBanner({ view, onCommand }: Props) {
  const projectId = view.projectInfo?.projectId ?? "";
  const offline = view.link?.offline === true;
  useEffect(() => {
    if (!offline) onCommand(control("backups.newer"));
  }, [projectId, offline, view.streamEpoch, onCommand]);
  const state = replyOf(view, "backups.newer");
  if (state?.newer !== true) return null;
  const versions = (state.versions ?? []) as readonly { id: string; description: string; hasPlanFiles: boolean }[];
  const newest = versions[0];
  return (
    <div className="ef-card glow-amber" role="alert" style={{ margin: "8px 14px 0", padding: "9px 13px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
      <span>
        "{String(state.title)}" was saved by a newer EF, so this copy cannot open it. Updating EF keeps everything.
        {newest ? ` The newest copy this EF can read is "${newest.description}".` : " There is no saved copy this EF can read."}
      </span>
      {newest ? (
        <ConfirmButton
          view={view}
          command={control("backups.restoreNewer", { target: state.target, id: newest.id })}
          onCommand={onCommand}
          question={`Go back to "${newest.description}"? EF's plan and history become what they were then${newest.hasPlanFiles ? ", and the plan files are written over" : ""}. The newer data is copied into the backups folder first. Your code is not changed.`}
          confirmLabel="Restore"
          className="ef-btn amber"
        >
          Restore an older copy
        </ConfirmButton>
      ) : null}
    </div>
  );
}

/** Another EF window has the project: say so, and offer to take it over. */
export function ReadOnlyBanner({ view, onCommand }: Props) {
  const projectId = view.projectInfo?.projectId ?? "";
  const offline = view.link?.offline === true;
  useEffect(() => {
    if (projectId && !offline) onCommand(control("project.writeState"));
  }, [projectId, offline, view.streamEpoch, onCommand]);
  // The newer answer wins: after "Use it here" its reply says whether the project is now writable.
  const state = replyOf(view, "project.useHere") ?? replyOf(view, "project.writeState");
  if (state?.writable !== false) return null;
  return (
    <div className="ef-card glow-amber" role="alert" style={{ margin: "8px 14px 0", padding: "9px 13px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
      <span>{typeof state.message === "string" ? state.message : "Another EF window has this project open, so this view is read-only."}</span>
      <ActionButton view={view} command={control("project.useHere")} onCommand={onCommand} className="ef-btn amber">
        Use it here
      </ActionButton>
    </div>
  );
}

/** The two ways to start: with the app's packages (and trying the app), or building only. */
export function StartBuildButtons({ view, onCommand, disabled, label, style }: Props & { readonly disabled: boolean; readonly label: string; readonly style?: CSSProperties }) {
  return (
    <div data-start-build="true" style={{ width: "100%" }}>
      <ActionButton view={view} command="plan-approve-start" onCommand={onCommand} className="ef-btn primary-emerald" disabled={disabled} {...(style ? { style } : {})}>
        {view.discovery?.planOnly ? BUILD_LATER : label}
      </ActionButton>
      {disabled ? null : (
        <>
          <p className="ef-muted-line">{view.discovery?.planOnly ? START_CONSENT.replace(/^Start build/, "Building") : START_CONSENT}</p>
          <ActionButton view={view} command="plan-approve-start-noinstall" onCommand={onCommand} title="No packages are downloaded, so the app is not type checked or tried">
            Start without installing
          </ActionButton>
        </>
      )}
    </div>
  );
}
