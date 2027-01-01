// The finished app first: open it, or put it in your folder. The chat's card does the same two things.
import { ActionButton } from "./ActionButton.js";
import { OverlapNotice } from "./LandingCard.js";
import { control, replyOf } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";
import { Creature, EmptyPage } from "../ocean/Ocean.js";

interface ReadyCardProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
  readonly onOpenApp: () => void;
}

/** The worker's face and sign for each result. Only "ready" gets the done tick. */
const LOOKS = {
  ready: { mood: "happy", sign: "done" },
  untried: { mood: "waving", sign: "waiting" },
  issues: { mood: "sad", sign: "failed" },
  unknown: { mood: "awake", sign: undefined },
} as const;

/** Only "ready" may sound finished: not tried and not known are said as what they are. */
const TITLES = {
  ready: ["Your app is ready", "Open it to try it, then put it in your folder to keep it."],
  untried: ["The code is written, but nobody has tried the app yet", "EF could not try it, so nobody knows yet that it works. Open it and try it yourself."],
  issues: ["The build finished with problems", "Some parts did not work. The chat says which ones."],
  unknown: ["Your app is built", "This screen has no record of what was tried. The chat says what was checked."],
} as const;

export function ReadyCard({ view, onCommand, onOpenApp }: ReadyCardProps) {
  if (view.discovery?.planOnly) return null;
  const status = replyOf(view, "landing.status");
  const waiting = typeof status?.unlandedCommits === "number" ? status.unlandedCommits : null;
  const built =
    view.work?.building !== true &&
    (view.projectInfo?.phase === "complete" || view.work?.lastBuild === "completed" || (view.work?.lastBuild === "failed" && (waiting ?? 0) > 0));
  if (!built) {
    return (
      <section className="ef-card" data-ready-card="not-built" style={{ marginBottom: 14 }}>
        <EmptyPage
          title={<h2 className="ef-section-title" style={{ fontSize: 17, margin: 0 }}>Your app is not built yet</h2>}
          line="It shows up here when the build has finished."
        />
      </section>
    );
  }
  const state = view.work?.lastBuild === "failed" ? "issues" : (view.work?.app ?? "unknown");
  const [title, text] = TITLES[state];
  const look = LOOKS[state];
  return (
    <section className={`ef-card ${state === "ready" ? "glow-emerald" : "glow-amber"}`} data-ready-card={state} style={{ marginBottom: 14, padding: "14px 16px" }}>
      <div className="ef-with-creature" style={{ marginBottom: 10 }}>
        <Creature mood={look.mood} hue={0} hat="hardhat" {...(look.sign ? { sign: look.sign } : {})} />
        <div>
          <h2 className="ef-section-title" style={{ fontSize: 21 }}>{title}</h2>
          <p style={{ fontSize: 14, margin: 0 }}>{text}</p>
        </div>
      </div>
      <div className="ef-row">
        <ActionButton
          view={view}
          command={control("preview.start")}
          onCommand={(command) => {
            onCommand(command);
            onOpenApp();
          }}
          className="ef-btn primary-emerald"
        >
          Open my app
        </ActionButton>
        {waiting === 0 ? null : (
          <ActionButton view={view} command="land:mine" onCommand={onCommand} className="ef-btn primary">
            Put it in my folder
          </ActionButton>
        )}
      </div>
      {waiting === 0 ? <p className="ef-muted-line">It is in your folder.</p> : null}
      <OverlapNotice view={view} onCommand={onCommand} />
    </section>
  );
}
