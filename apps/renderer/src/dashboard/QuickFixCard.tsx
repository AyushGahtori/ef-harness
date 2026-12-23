import { useEffect } from "react";
import { ActionButton } from "./ActionButton.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { control, replyOf } from "../shell/controls.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";

interface QuickFixCardProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
}

interface QuickReply {
  readonly waiting?: { readonly kind: "change" | "feature"; readonly title: string; readonly files: readonly string[] } | null;
  readonly kept?: { readonly title: string; readonly commit: string } | null;
}

/** A small fix or feature that waits for a yes or no, as buttons, and the undo of the last one kept. */
export function QuickFixCard({ view, onCommand }: QuickFixCardProps) {
  const projectId = view.projectInfo?.projectId ?? "";
  const offline = view.link?.offline === true;
  // A new chat line can put a change up or answer it.
  const chat = view.inbox.filter((item) => item.bucket === "chat");
  const lastLine = `${String(chat.length)}:${chat.at(-1)?.id ?? ""}`;
  useEffect(() => {
    if (projectId && !offline) onCommand(control("quick.state"));
  }, [projectId, offline, lastLine, onCommand]);

  const state = replyOf(view, "quick.state") as QuickReply | null;
  const waiting = state?.waiting ?? null;
  const kept = state?.kept ?? null;
  if (!waiting && !kept) return null;
  const feature = waiting?.kind === "feature";

  return (
    <section className="ef-card ef-needs">
      {waiting ? (
        <div className="ef-need">
          <h3>{feature ? "Build this feature?" : "A small fix is ready. Keep it?"}</h3>
          <p>{waiting.title}</p>
          <p className="ef-muted-line" style={{ overflowWrap: "anywhere" }}>
            {feature ? "It would change" : "Changed"}: {waiting.files.join(", ")}.{" "}
            {feature ? "It is built on a separate copy first." : "The checks and the full difference are in chat. Your project is not changed yet."}
          </p>
          <div className="ef-row">
            <ActionButton view={view} command={control("quick.answer", { answer: "yes" })} onCommand={onCommand} className="ef-btn primary">
              {feature ? "Yes, build it" : "Yes, keep it"}
            </ActionButton>
            <ActionButton view={view} command={control("quick.answer", { answer: "no" })} onCommand={onCommand}>
              {feature ? "No" : "No, throw it away"}
            </ActionButton>
          </div>
        </div>
      ) : null}
      {kept ? (
        <div className="ef-need">
          <p>Last small fix kept: {kept.title}</p>
          <ConfirmButton
            view={view}
            command={control("quick.undo")}
            onCommand={onCommand}
            question={`Undo "${kept.title}"? A new commit takes that one change out again. Nothing else is touched.`}
            confirmLabel="Undo it"
          >
            Undo this fix
          </ConfirmButton>
        </div>
      ) : null}
    </section>
  );
}
