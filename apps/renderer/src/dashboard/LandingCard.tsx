import { useEffect } from "react";
import { ActionButton } from "./ActionButton.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { control, replyOf } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";
import { PLAN_ONLY_TEXT } from "../shell/run-status.js";

interface LandingCardProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** The person's own unsaved edits and the build changed the same files: nothing is merged, a new branch is offered. */
export function OverlapNotice({ view, onCommand }: LandingCardProps) {
  const status = replyOf(view, "landing.status");
  const check = replyOf(view, "landing.preflight");
  const waiting = typeof status?.unlandedCommits === "number" ? status.unlandedCommits : null;
  if (check === null || check.unlandedCommits !== waiting || check.harnessIntegrationSha !== status?.integrationSha || check.path !== "C") return null;
  const branch = typeof status?.targetBranch === "string" ? status.targetBranch : "your branch";
  return (
    <div className="ef-fix-line" role="alert">
      <p>Your own unsaved edits overlap the build, so nothing has been merged: {list(check.overlappingPaths).join(", ")}</p>
      <p>Commit or move those files and check again, or keep your branch as it is:</p>
      <ConfirmButton
        view={view}
        command={control("landing.execute", { overlapChoice: "land_separate_branch" })}
        onCommand={onCommand}
        question={`Create a new branch holding the build? ${branch} and your unsaved edits are left exactly as they are.`}
        confirmLabel="Create the branch"
      >
        Put it on a new branch
      </ConfirmButton>
    </div>
  );
}

/** Whether the branch can ship, and the one way the finished build gets into it. */
export function LandingCard({ view, onCommand }: LandingCardProps) {
  const projectId = view.projectInfo?.projectId ?? "";
  const offline = view.link?.offline === true;
  const building = view.work?.building === true;

  useEffect(() => {
    onCommand(control("ship.readiness"));
    onCommand(control("landing.status"));
  }, [projectId, offline, building, onCommand]);

  const ready = replyOf(view, "ship.readiness");
  const status = replyOf(view, "landing.status");
  const check = replyOf(view, "landing.preflight");
  const blockers = (ready?.blockers ?? []) as { code: string; message: string; fix: string }[];
  const branch = typeof status?.targetBranch === "string" ? status.targetBranch : "your branch";
  const waiting = typeof status?.unlandedCommits === "number" ? status.unlandedCommits : null;
  // A check is only good for the build it looked at.
  const current = check !== null && check.unlandedCommits === waiting && check.harnessIntegrationSha === status?.integrationSha;
  const overlaps = current && check.path === "C";
  const files = current && typeof check.changedFileCount === "number" ? check.changedFileCount : null;

  // Nothing was built, on purpose: a list of what stops shipping would only be noise.
  if (view.discovery?.planOnly) {
    return (
      <section className="ef-card" style={{ marginBottom: 14 }}>
        <h3 className="ef-section-title">{PLAN_ONLY_TEXT}</h3>
        <div className="ef-muted-line">There is nothing to ship until you build the app.</div>
      </section>
    );
  }

  return (
    <section className="ef-card" style={{ marginBottom: 14 }}>
      <h3 className="ef-section-title">Put the build into your branch</h3>
      {status === null ? (
        <div className="ef-muted-line">Not checked yet.</div>
      ) : waiting === 0 ? (
        <div className="ef-muted-line">There is nothing waiting to go into {branch}.</div>
      ) : (
        <>
          <p className="ef-muted-line">
            {String(waiting)} saved change(s) from the build are not in {branch} yet.
          </p>
          <div className="ef-setting">
            <ActionButton view={view} command={control("landing.preflight")} onCommand={onCommand} disabled={building} title={building ? "Available once the build finishes" : ""}>
              Check what would change
            </ActionButton>
            {current && !overlaps ? (
              <ConfirmButton
                view={view}
                command={control("landing.execute", { commit: status.integrationSha })}
                onCommand={onCommand}
                className="ef-btn primary"
                question={`Merge ${String(waiting)} change(s), touching ${files === null ? "an unknown number of" : String(files)} file(s), into ${branch}? You can undo this afterwards.`}
                confirmLabel={`Merge into ${branch}`}
              >
                Put into {branch}
              </ConfirmButton>
            ) : null}
          </div>
          <OverlapNotice view={view} onCommand={onCommand} />
        </>
      )}
      {status?.lastReceipt && status.canUndo !== false ? (
        <div className="ef-setting">
          <ConfirmButton
            view={view}
            command={control("landing.undo")}
            onCommand={onCommand}
            question={`Move ${branch} back to how it was before the build was merged? It is refused if the branch has changed since or those files have edits.`}
            confirmLabel="Undo the merge"
          >
            Undo the last merge
          </ConfirmButton>
        </div>
      ) : null}

      <h3 className="ef-section-title" style={{ marginTop: 14 }}>Ready to publish?</h3>
      {ready === null ? (
        <div className="ef-muted-line">Not checked yet.</div>
      ) : ready.ready === true ? (
        <div className="ef-muted-line">✓ This branch can be shipped.</div>
      ) : (
        <ul className="ef-check-list">
          {blockers.map((blocker) => (
            <li key={blocker.code}>
              ✗ {blocker.message}
              <div className="ef-fix-line">{blocker.fix}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
