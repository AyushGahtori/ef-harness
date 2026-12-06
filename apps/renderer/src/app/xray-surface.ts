import { escapeHtml } from "./escape.js";

export interface XrayAnomalyView {
  readonly id: string;
  readonly kind: string;
  readonly severity: "low" | "medium" | "high";
  readonly message: string;
  readonly path?: string;
}

export interface XrayAreaView {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly fileCount: number;
  readonly symbolCount: number;
  readonly keyFiles: readonly string[];
  readonly componentNodeIds: readonly string[];
  readonly health: "healthy" | "degraded" | "broken" | "unknown";
  readonly anomalies: readonly XrayAnomalyView[];
  readonly disposition: string;
  readonly suggestedDisposition: string;
}

export interface XraySnapshotView {
  readonly schema: "brownfield-xray@1";
  readonly generatedAtMs: number;
  readonly commitSha: string;
  readonly areas: readonly XrayAreaView[];
  readonly summary: {
    readonly totalAreas: number;
    readonly healthy: number;
    readonly degraded: number;
    readonly broken: number;
    readonly unknown: number;
    readonly totalAnomalies: number;
  };
}

export function parseXraySnapshot(raw: unknown): XraySnapshotView | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<XraySnapshotView>;
  if (obj.schema !== "brownfield-xray@1" || !Array.isArray(obj.areas) || !obj.summary) {
    return null;
  }
  return obj as XraySnapshotView;
}

/** Compact X-Ray summary card suitable for embedding in overview or opening views. */
export function renderXrayCard(snapshot: XraySnapshotView | null): string {
  if (!snapshot) {
    return (
      `<article data-card="brownfield-xray" data-xray-empty="true">` +
      `<h3>Repository X-Ray</h3>` +
      `<p>No X-Ray clusters yet. Open an existing repository to scan App Areas.</p>` +
      `</article>`
    );
  }
  const { summary } = snapshot;
  return (
    `<article data-card="brownfield-xray" data-xray-areas="${String(summary.totalAreas)}">` +
    `<header><h3>Repository X-Ray</h3><span>${escapeHtml(snapshot.commitSha.slice(0, 12))}</span></header>` +
    `<dl>` +
    `<dt>App Areas</dt><dd>${String(summary.totalAreas)}</dd>` +
    `<dt>Healthy</dt><dd>${String(summary.healthy)}</dd>` +
    `<dt>Degraded</dt><dd>${String(summary.degraded)}</dd>` +
    `<dt>Broken</dt><dd>${String(summary.broken)}</dd>` +
    `<dt>Anomalies</dt><dd>${String(summary.totalAnomalies)}</dd>` +
    `</dl>` +
    `</article>`
  );
}

/** Full X-Ray tab surface (compatible with full shell and `?embed=1&tab=xray`). */
export function renderXrayTabSurface(snapshot: XraySnapshotView | null): string {
  const card = renderXrayCard(snapshot);
  if (!snapshot || snapshot.areas.length === 0) {
    return `<div data-xray-root="true">${card}</div>`;
  }
  const rows = snapshot.areas
    .map((area) => {
      const anomalyList =
        area.anomalies.length === 0
          ? "<span>None</span>"
          : `<ul>${area.anomalies
              .slice(0, 5)
              .map(
                (a) =>
                  `<li data-anomaly-severity="${escapeHtml(a.severity)}">[${escapeHtml(a.severity)}] ${escapeHtml(a.message)}</li>`,
              )
              .join("")}</ul>`;
      return (
        `<tr data-app-area="${escapeHtml(area.id)}" data-health="${escapeHtml(area.health)}">` +
        `<td><strong>${escapeHtml(area.name)}</strong><br><small>${escapeHtml(area.keyFiles.slice(0, 3).join(", "))}</small></td>` +
        `<td>${escapeHtml(area.health)}</td>` +
        `<td>${String(area.fileCount)} files / ${String(area.symbolCount)} symbols</td>` +
        `<td>${escapeHtml(area.disposition === "undecided" ? `Suggested: ${area.suggestedDisposition}` : area.disposition)}</td>` +
        `<td>${anomalyList}</td>` +
        `</tr>`
      );
    })
    .join("");
  return (
    `<div data-xray-root="true">` +
    `${card}` +
    `<table data-xray-table="true"><thead><tr>` +
    `<th>App Area</th><th>Health</th><th>Size</th><th>Disposition</th><th>Anomalies</th>` +
    `</tr></thead><tbody>${rows}</tbody></table>` +
    `</div>`
  );
}
