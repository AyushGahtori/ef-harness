import { memo, useState } from "react";
import { ActionButton } from "./ActionButton.js";
import { StartBuildButtons } from "./RecoveryControls.js";
import { control, replyOf } from "../shell/controls.js";
import { PLAN_ONLY_TEXT } from "../shell/run-status.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";

interface PreviewPanelProps {
  readonly view: DaemonView;
  readonly onSendPointToFix: (input: {
    readonly instruction: string;
    readonly target: string;
    readonly selector?: string;
    readonly efSource?: string | null;
    readonly route?: string;
  }) => boolean;
  readonly onCommand: (command: DashboardCommand) => void;
}

export const PreviewPanel = memo(function PreviewPanel({ view, onSendPointToFix, onCommand }: PreviewPanelProps) {
  const [pointToFix, setPointToFix] = useState(false);
  const [mode, setMode] = useState<"preview" | "devtools">("preview");
  const [viewport, setViewport] = useState<"desktop" | "tablet" | "mobile">("desktop");
  const [selector, setSelector] = useState("main[aria-label]");
  const [bugNote, setBugNote] = useState("");
  const [sentNotice, setSentNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const previewUrl = view.previewUrl ?? null;
  const started = replyOf(view, "preview.start");
  const serverState = typeof started?.state === "string" ? started.state : null;
  const startError = !previewUrl && typeof started?.reason === "string" ? started.reason : null;
  const projectId = view.projectInfo?.projectId ?? view.project.id;
  const partition = `persist:ef-preview-${projectId}`;
  // A plan already started, building or built has no first build left to start from this page.
  const phase = view.projectInfo?.phase ?? null;
  const built = phase === "complete";
  const buildStarted = built || phase === "building" || view.buildActivity?.running === true ||
    (view.planPreview?.approved === true && view.planPreview.waitingForExplicitStart !== true);
  const planOnly = view.discovery?.planOnly === true;
  const frameWidth = viewport === "mobile" ? "390px" : viewport === "tablet" ? "768px" : "100%";

  const submitFix = () => {
    const trimmed = bugNote.trim();
    if (!trimmed) return;
    onSendPointToFix({
      instruction: trimmed,
      target: selector,
      selector,
      route: previewUrl ?? "#/",
    });
    setSentNotice("Fix request sent to EF Harness chat.");
    setBugNote("");
  };

  return (
    <div className="ef-dash-panel" data-panel="preview">
      <div className="ef-sub-bar">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span className={`ef-pill-badge ${previewUrl ? "emerald" : "indigo"}`}>
            <span className={`ef-dot-live ${previewUrl ? "" : "cyan"}`} />
            {previewUrl ? `Previewing · ${previewUrl}` : built ? "Preview not running" : planOnly ? "No code will be written" : "Preview Idle · Waiting for build"}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className={`ef-btn ${pointToFix ? "amber" : ""}`}
            aria-pressed={pointToFix}
            onClick={() => {
              setPointToFix((p) => !p);
              setSentNotice(null);
            }}
          >
            ⌖ Point to Fix {pointToFix ? "Active" : ""}
          </button>
          <div className="ef-seg-group">
            <button type="button" className={`ef-seg-btn ${mode === "preview" ? "active" : ""}`} onClick={() => setMode("preview")}>
              App Frame
            </button>
            <button type="button" className={`ef-seg-btn ${mode === "devtools" ? "active" : ""}`} onClick={() => setMode("devtools")}>
              State &amp; Console
            </button>
          </div>
          <ActionButton view={view} command={control("preview.start")} onCommand={onCommand}>
            Start preview
          </ActionButton>
          {previewUrl ? (
            <a className="ef-btn" href={previewUrl} target="_blank" rel="noreferrer">
              Open in browser
            </a>
          ) : null}
          <button type="button" className="ef-btn" onClick={() => setReloadKey((k) => k + 1)}>
            ↻ Reload
          </button>
          <select
            aria-label="Preview viewport size"
            value={viewport}
            onChange={(e) => setViewport(e.target.value as "desktop" | "tablet" | "mobile")}
            style={{
              background: "var(--efd-bg-elevated)",
              color: "var(--efd-text)",
              border: "1px solid var(--efd-border-strong)",
              borderRadius: 8,
              padding: "5px 10px",
              fontSize: 12,
            }}
          >
            <option value="desktop">Desktop (1280×800)</option>
            <option value="tablet">Tablet (768×1024)</option>
            <option value="mobile">Mobile (390×844)</option>
          </select>
        </div>
      </div>

      {mode === "preview" ? (
        <div className={pointToFix ? "ef-split-with-drawer" : ""}>
          <div
            className={`ef-card ${pointToFix ? "glow-amber" : ""}`}
            style={{ padding: 0, overflow: "hidden", minHeight: 480, display: "flex", flexDirection: "column", alignItems: "center", background: "var(--efd-bg-inset)" }}
          >
            <div
              style={{
                width: "100%",
                padding: "8px 14px",
                borderBottom: "1px solid var(--efd-border)",
                display: "flex",
                alignItems: "center",
                gap: 7,
                background: "var(--efd-bg-elevated)",
              }}
            >
              <span style={{ width: 9, height: 9, borderRadius: 99, background: "var(--efd-rose)" }} />
              <span style={{ width: 9, height: 9, borderRadius: 99, background: "var(--efd-amber)" }} />
              <span style={{ width: 9, height: 9, borderRadius: 99, background: "var(--efd-emerald)" }} />
              <span style={{ fontSize: 12, color: "var(--efd-text-muted)", marginLeft: 8, fontFamily: "var(--efd-mono)" }}>
                {previewUrl ?? (planOnly ? "No app yet" : "No preview URL published yet")}
              </span>
            </div>

            {previewUrl ? (
              <iframe
                key={reloadKey}
                src={previewUrl}
                // The app may run its own scripts and keep its data; it may not take this window somewhere else.
                sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads"
                title="EF Live App Preview"
                style={{ width: frameWidth, flex: 1, minHeight: 440, border: "none", background: "#ffffff" }}
              />
            ) : (
              <div style={{ flex: 1, width: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 32, textAlign: "center", gap: 10 }}>
                <div style={{ fontSize: 28, color: "var(--efd-cyan)" }}>▣</div>
                <div style={{ fontSize: 15.5, fontWeight: 600, color: "var(--efd-text)" }}>
                  {planOnly ? PLAN_ONLY_TEXT : `No running preview server yet for ${view.projectInfo?.title ?? view.project.name}`}
                </div>
                <p style={{ maxWidth: 440, fontSize: 12.5, color: "var(--efd-text-muted)", margin: 0, lineHeight: 1.5 }}>
                  {built ? "Press Start preview to try your app." : planOnly ? "There is no app to preview until you build it." : "Press Start preview once there is an app to run."}
                </p>
                {planOnly ? null : <p className="ef-muted-line" role="status">Preview server: {serverState ?? "not started from here"}</p>}
                {startError ? <div className="ef-fix-line" role="alert">{startError}</div> : null}
                <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                  {buildStarted ? null : (
                    <StartBuildButtons view={view} onCommand={onCommand} disabled={!view.planPreview?.available} label="▶ Start Build" />
                  )}
                  <button type="button" className="ef-btn" onClick={() => setMode("devtools")}>
                    Inspect State
                  </button>
                </div>
              </div>
            )}
          </div>

          {pointToFix ? (
            <aside className="ef-drawer" aria-label="Point to Fix Inspector">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                <span style={{ color: "var(--efd-cyan)", fontWeight: 700, fontSize: 12 }}>⌖ POINT TO FIX ACTIVE</span>
                <button type="button" className="ef-btn" style={{ padding: "2px 8px" }} onClick={() => setPointToFix(false)}>
                  ✕
                </button>
              </div>
              <div className="ef-section-kicker">Selector</div>
              <input
                type="text"
                value={selector}
                onChange={(e) => setSelector(e.target.value)}
                style={{ width: "100%", background: "var(--efd-bg-inset)", color: "var(--efd-text)", border: "1px solid var(--efd-border-strong)", borderRadius: 8, padding: "7px 10px", fontSize: 12, fontFamily: "var(--efd-mono)", marginBottom: 10 }}
              />
              <div className="ef-section-kicker">Fix Instruction</div>
              <textarea
                rows={4}
                placeholder="Describe what to change on this element…"
                value={bugNote}
                onChange={(e) => setBugNote(e.target.value)}
                style={{ width: "100%", background: "var(--efd-bg-inset)", color: "var(--efd-text)", border: "1px solid var(--efd-border-strong)", borderRadius: 8, padding: "8px 10px", fontSize: 12.5, fontFamily: "inherit", resize: "vertical", marginBottom: 10 }}
              />
              <button type="button" className="ef-btn primary-indigo" style={{ width: "100%" }} onClick={submitFix}>
                Send Fix Request to EF Harness
              </button>
              {sentNotice ? <div style={{ marginTop: 8, fontSize: 12, color: "var(--efd-emerald)" }}>{sentNotice}</div> : null}
            </aside>
          ) : null}
        </div>
      ) : (
        <div className="ef-grid-2">
          <div className="ef-card">
            <div className="ef-section-kicker">SANDBOX PARTITION</div>
            <div className="ef-code-box" style={{ marginTop: 6 }}>
{JSON.stringify({ partition, previewUrl, projectId, status: previewUrl ? "live" : "idle" }, null, 2)}
            </div>
          </div>
          <div className="ef-card">
            <div className="ef-section-kicker">LIVE ACTIVITY STREAM</div>
            <div className="ef-code-box" style={{ marginTop: 6 }}>
              <div>[INFO] Partition: {partition}</div>
              <div>[INFO] URL: {previewUrl ?? "not started"}</div>
              {view.buildActivity ? <div>[BUILD] {view.buildActivity.label} — {view.buildActivity.detail}</div> : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
