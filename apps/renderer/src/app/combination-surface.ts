import { escapeHtml } from "./escape.js";

export interface CombinationRadarPointView {
  readonly dimensionId: string;
  readonly label: string;
  readonly score: number;
  readonly status: "pass" | "warn" | "fail" | "unchecked";
  readonly evidenceCount: number;
}

export interface CombinationChunkView {
  readonly id: string;
  readonly title: string;
  readonly dependsOn: readonly string[];
  readonly status: "pending" | "in_progress" | "completed" | "blocked";
  readonly tier0TokensSaved: number;
  readonly llmTokensUsed: number;
}

export interface CombinationFindingView {
  readonly id: string;
  readonly category: string;
  readonly severity: "blocker" | "high" | "medium" | "low";
  readonly title: string;
  readonly filePath: string;
  readonly line: number | null;
  readonly detail: string;
  readonly resolved: boolean;
  readonly resolution: string | null;
}

export interface CombinationLogEntryView {
  readonly seq: number;
  readonly timestampMs: number;
  readonly level: "info" | "warn" | "error";
  readonly chunkId: string | null;
  readonly message: string;
}

export interface CombinationHandoffView {
  readonly handoffId: string;
  readonly createdAtMs: number;
  readonly remainingChunks: readonly string[];
  readonly unresolvedBlockers: readonly string[];
  readonly sha256: string;
  readonly exportPath: string | null;
}

export interface CombinationCertificateView {
  readonly certificateId: string;
  readonly issuedAtMs: number;
  readonly digestSha256: string;
  readonly totalChunks: number;
  readonly completedChunks: number;
  readonly unresolvedBlockers: number;
}

export interface CombinationSnapshotView {
  readonly schema: "combination-surface@1";
  readonly runId: string;
  readonly projectId: string;
  readonly status: "auditing" | "planned" | "running" | "paused" | "completed" | "certified";
  readonly activeChunkId: string | null;
  readonly tier0TokensSaved: number;
  readonly llmTokensUsed: number;
  readonly radar: readonly CombinationRadarPointView[];
  readonly chunks: readonly CombinationChunkView[];
  readonly findings: readonly CombinationFindingView[];
  readonly logs: readonly CombinationLogEntryView[];
  readonly handoff: CombinationHandoffView | null;
  readonly certificate: CombinationCertificateView | null;
}

export function parseCombinationSnapshot(raw: unknown): CombinationSnapshotView | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<CombinationSnapshotView>;
  if (obj.schema !== "combination-surface@1" || typeof obj.runId !== "string") {
    return null;
  }
  return {
    schema: "combination-surface@1",
    runId: obj.runId,
    projectId: typeof obj.projectId === "string" ? obj.projectId : "",
    status: obj.status ?? "auditing",
    activeChunkId: typeof obj.activeChunkId === "string" ? obj.activeChunkId : null,
    tier0TokensSaved: typeof obj.tier0TokensSaved === "number" ? obj.tier0TokensSaved : 0,
    llmTokensUsed: typeof obj.llmTokensUsed === "number" ? obj.llmTokensUsed : 0,
    radar: Array.isArray(obj.radar) ? obj.radar : [],
    chunks: Array.isArray(obj.chunks) ? obj.chunks : [],
    findings: Array.isArray(obj.findings) ? obj.findings : [],
    logs: Array.isArray(obj.logs) ? obj.logs : [],
    handoff: obj.handoff ?? null,
    certificate: obj.certificate ?? null,
  };
}

function renderRadarHeatmap(radar: readonly CombinationRadarPointView[]): string {
  const cells = radar
    .map(
      (pt) =>
        `<div data-radar-dimension="${escapeHtml(pt.dimensionId)}" data-radar-status="${escapeHtml(pt.status)}">` +
        `<strong>${escapeHtml(pt.label)}</strong>` +
        `<span>${pt.status === "unchecked" ? "Not checked" : `${String(pt.score)}%`}</span>` +
        `<small>${String(pt.evidenceCount)} evidence</small>` +
        `</div>`,
    )
    .join("");
  return (
    `<section data-combination-radar="true" data-radar-count="${String(radar.length)}">` +
    `<h3>12-Point Audit Radar</h3>` +
    `<div data-radar-grid="true">${cells || "<p>No radar points scanned yet.</p>"}</div>` +
    `</section>`
  );
}

function renderProgressLedger(snapshot: CombinationSnapshotView): string {
  const rows = snapshot.chunks
    .map(
      (chunk) =>
        `<tr data-chunk-id="${escapeHtml(chunk.id)}" data-chunk-status="${escapeHtml(chunk.status)}">` +
        `<td><strong>${escapeHtml(chunk.id)}</strong></td>` +
        `<td>${escapeHtml(chunk.title)}</td>` +
        `<td>${escapeHtml(chunk.dependsOn.join(", ") || "—")}</td>` +
        `<td>${escapeHtml(chunk.status)}</td>` +
        `<td>${String(chunk.tier0TokensSaved)}</td>` +
        `<td>${String(chunk.llmTokensUsed)}</td>` +
        `</tr>`,
    )
    .join("");

  return (
    `<section data-combination-ledger="true" ` +
    `data-tier0-tokens-saved="${String(snapshot.tier0TokensSaved)}" ` +
    `data-llm-tokens-used="${String(snapshot.llmTokensUsed)}">` +
    `<header><h3>C01..CN Progress Ledger</h3>` +
    `<div data-token-counter="true">` +
    `<span>Tier-0 Saved: <strong>${String(snapshot.tier0TokensSaved)}</strong> tok</span>` +
    `<span>LLM Used: <strong>${String(snapshot.llmTokensUsed)}</strong> tok</span>` +
    `</div></header>` +
    `<table><thead><tr><th>Chunk</th><th>Title</th><th>Deps</th><th>Status</th><th>Tier-0 Saved</th><th>LLM Used</th></tr></thead>` +
    `<tbody>${rows || `<tr><td colspan="6">No chunks planned yet.</td></tr>`}</tbody></table>` +
    `</section>`
  );
}

function renderSeamInspector(findings: readonly CombinationFindingView[]): string {
  const items = findings
    .map(
      (f) =>
        `<li data-seam-id="${escapeHtml(f.id)}" data-seam-severity="${escapeHtml(f.severity)}" data-seam-resolved="${String(f.resolved)}">` +
        `<strong>${escapeHtml(f.id)}</strong> [${escapeHtml(f.severity)}] ${escapeHtml(f.title)} ` +
        `<code>${escapeHtml(f.filePath)}${f.line !== null ? `:${String(f.line)}` : ""}</code>` +
        `<p>${escapeHtml(f.detail)}</p>` +
        (f.resolved
          ? `<span data-seam-resolution="true">Resolved: ${escapeHtml(f.resolution ?? "done")}</span>`
          : `<button type="button" data-command="combination-resolve-blocker" data-finding-id="${escapeHtml(f.id)}">Resolve</button>`) +
        `</li>`,
    )
    .join("");

  return (
    `<section data-combination-seams="true" data-seams-count="${String(findings.length)}">` +
    `<h3>F-xxx Seam Inspector</h3>` +
    `<ul>${items || "<li>No seam findings recorded.</li>"}</ul>` +
    `</section>`
  );
}

function renderLiveLog(logs: readonly CombinationLogEntryView[]): string {
  const lines = logs
    .map(
      (entry) =>
        `<div data-log-seq="${String(entry.seq)}" data-log-level="${escapeHtml(entry.level)}">` +
        `<span>[${escapeHtml(entry.level)}]</span>` +
        (entry.chunkId ? ` <code>${escapeHtml(entry.chunkId)}</code>` : "") +
        ` <span>${escapeHtml(entry.message)}</span>` +
        `</div>`,
    )
    .join("");
  return (
    `<section data-combination-log="true">` +
    `<h3>Live fixing_run.md Log</h3>` +
    `<div data-log-stream="true">${lines || "<p>No log entries yet.</p>"}</div>` +
    `</section>`
  );
}

function renderHandoffAndCertificate(snapshot: CombinationSnapshotView): string {
  const handoffMarkup = snapshot.handoff
    ? `<div data-combination-handoff="true" data-handoff-id="${escapeHtml(snapshot.handoff.handoffId)}">` +
      `<h4>Cloud Handoff Bundle</h4>` +
      `<p>SHA-256: <code>${escapeHtml(snapshot.handoff.sha256)}</code></p>` +
      `<p>Remaining Chunks: ${String(snapshot.handoff.remainingChunks.length)} | Unresolved Blockers: ${String(snapshot.handoff.unresolvedBlockers.length)}</p>` +
      `</div>`
    : `<div data-combination-handoff="true" data-handoff-empty="true">` +
      `<h4>Cloud Handoff</h4>` +
      `<button type="button" data-command="combination-handoff-export">Export Cloud Handoff</button>` +
      `</div>`;

  const certMarkup = snapshot.certificate
    ? `<div data-combination-certificate="true" data-certificate-id="${escapeHtml(snapshot.certificate.certificateId)}">` +
      `<h4>Phase 9 Launch Certificate</h4>` +
      `<p>Digest: <code>${escapeHtml(snapshot.certificate.digestSha256)}</code></p>` +
      `<p>Completed: ${String(snapshot.certificate.completedChunks)} / ${String(snapshot.certificate.totalChunks)} chunks</p>` +
      `</div>`
    : `<div data-combination-certificate="true" data-certificate-pending="true">` +
      `<h4>Phase 9 Launch Certificate</h4>` +
      `<button type="button" data-command="combination-certify-launch">Certify Launch</button>` +
      `</div>`;

  return `<section data-combination-closure="true">${handoffMarkup}${certMarkup}</section>`;
}

/** Full Combination tab surface (compatible with full shell and `?embed=1&tab=combination&project=<id>`). */
export function renderCombinationTabSurface(snapshot: CombinationSnapshotView | null): string {
  if (!snapshot) {
    return (
      `<div data-combination-root="true" data-combination-empty="true">` +
      `<header><h2>Wave Combination &amp; Audit</h2></header>` +
      `<p>No active combination run. Start an audit to inspect the 12-point radar, C01..CN ledger, and F-xxx seams.</p>` +
      `<button type="button" data-command="combination-audit-start">Start Combination Audit</button>` +
      `</div>`
    );
  }

  return (
    `<div data-combination-root="true" data-run-id="${escapeHtml(snapshot.runId)}" data-run-status="${escapeHtml(snapshot.status)}">` +
    `<header data-combination-header="true">` +
    `<h2>Wave Combination (${escapeHtml(snapshot.runId)})</h2>` +
    `<span data-combination-status="${escapeHtml(snapshot.status)}">${escapeHtml(snapshot.status)}</span>` +
    `</header>` +
    renderRadarHeatmap(snapshot.radar) +
    renderProgressLedger(snapshot) +
    renderSeamInspector(snapshot.findings) +
    renderLiveLog(snapshot.logs) +
    renderHandoffAndCertificate(snapshot) +
    `</div>`
  );
}
