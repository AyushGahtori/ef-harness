import { memo, useState } from "react";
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
  readonly onCommand: (command: string) => void;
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
  const projectId = view.projectInfo?.projectId ?? view.project.id;
  const partition = `persist:ef-preview-${projectId}`;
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
            {previewUrl ? `Previewing · ${previewUrl}` : "Preview Idle · Waiting for build"}
          </span>
          <span className="ef-pill-badge" style={{ fontFamily: "var(--efd-mono)", fontSize: 11 }}>
            {partition}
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
          <button type="button" className="ef-btn" onClick={() => setReloadKey((k) => k + 1)}>
            ↻ Reload
          </button>
          <select
            aria-label="Preview viewport size"
            value={viewport}
            onChange={(e) => setViewport(e.target.value as "desktop" | "tablet" | "mobile")}
            style={{
              background: "#111622",
              color: "#e2e8f0",
              border: "1px solid rgba(148,163,184,0.22)",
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
            style={{ padding: 0, overflow: "hidden", minHeight: 480, display: "flex", flexDirection: "column", alignItems: "center", background: "#090c12" }}
          >
            <div
              style={{
                width: "100%",
                padding: "8px 14px",
                borderBottom: "1px solid rgba(148,163,184,0.12)",
                display: "flex",
                alignItems: "center",
                gap: 7,
                background: "#111622",
              }}
            >
              <span style={{ width: 9, height: 9, borderRadius: 99, background: "#f43f5e" }} />
              <span style={{ width: 9, height: 9, borderRadius: 99, background: "#fbbf24" }} />
              <span style={{ width: 9, height: 9, borderRadius: 99, background: "#34d399" }} />
              <span style={{ fontSize: 11.5, color: "#94a3b8", marginLeft: 8, fontFamily: "var(--efd-mono)" }}>
                {previewUrl ?? "No preview URL published yet"}
              </span>
            </div>

            {previewUrl ? (
              <iframe
                key={reloadKey}
                src={previewUrl}
                title="EF Live App Preview"
                style={{ width: frameWidth, flex: 1, minHeight: 440, border: "none", background: "#ffffff" }}
              />
            ) : (
              <div style={{ flex: 1, width: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 32, textAlign: "center", gap: 10 }}>
                <div style={{ fontSize: 28, color: "#22d3ee" }}>▣</div>
                <div style={{ fontSize: 15.5, fontWeight: 600, color: "#eef2ff" }}>
                  No running preview server yet for {view.projectInfo?.title ?? view.project.name}
                </div>
                <p style={{ maxWidth: 440, fontSize: 12.5, color: "#94a3b8", margin: 0, lineHeight: 1.5 }}>
                  Once Phase 0 starter and your first feature land, EF Harness boots the dev server in the isolated
                  partition and displays it live here.
                </p>
                <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                  <button type="button" className="ef-btn primary-emerald" onClick={() => onCommand("plan-approve-start")}>
                    ▶ Start Build
                  </button>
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
                <span style={{ color: "#22d3ee", fontWeight: 700, fontSize: 12 }}>⌖ POINT TO FIX ACTIVE</span>
                <button type="button" className="ef-btn" style={{ padding: "2px 8px" }} onClick={() => setPointToFix(false)}>
                  ✕
                </button>
              </div>
              <div className="ef-section-kicker">Selector</div>
              <input
                type="text"
                value={selector}
                onChange={(e) => setSelector(e.target.value)}
                style={{ width: "100%", background: "#090c12", color: "#e2e8f0", border: "1px solid rgba(148,163,184,0.22)", borderRadius: 8, padding: "7px 10px", fontSize: 12, fontFamily: "var(--efd-mono)", marginBottom: 10 }}
              />
              <div className="ef-section-kicker">Fix Instruction</div>
              <textarea
                rows={4}
                placeholder="Describe what to change on this element…"
                value={bugNote}
                onChange={(e) => setBugNote(e.target.value)}
                style={{ width: "100%", background: "#090c12", color: "#eef2ff", border: "1px solid rgba(148,163,184,0.22)", borderRadius: 8, padding: "8px 10px", fontSize: 12.5, fontFamily: "inherit", resize: "vertical", marginBottom: 10 }}
              />
              <button type="button" className="ef-btn primary-indigo" style={{ width: "100%" }} onClick={submitFix}>
                Send Fix Request to EF Harness
              </button>
              {sentNotice ? <div style={{ marginTop: 8, fontSize: 12, color: "#6ee7b7" }}>{sentNotice}</div> : null}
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
