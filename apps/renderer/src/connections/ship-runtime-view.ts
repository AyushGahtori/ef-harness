import type { RuntimeSnapshotSection } from "@ef-harness/shared-contracts";
import { escapeHtml } from "../app/escape.js";
import { renderRuntimeStatus } from "../app/plan-surface.js";

/**
 * Ship tab runtime block.
 *
 * `renderRuntimeStatus` stays the one-line runtime verdict shared with the Spec / Plan
 * tab; the Ship tab additionally shows the probe receipt (version, trust, status), the
 * provider key the daemon reports for the active session, and the live coding
 * sessions. A missing probe, a signed-out provider, and an idle runtime all get an
 * explicit line so the tab never shows an unexplained empty area.
 */
export function renderShipRuntimeStatus(runtime: RuntimeSnapshotSection | null): string {
  return [
    renderRuntimeStatus(runtime),
    renderProbeReceipt(runtime),
    renderProviderKey(runtime),
    renderSessions(runtime),
  ].join("");
}

function renderProbeReceipt(runtime: RuntimeSnapshotSection | null): string {
  if (!runtime) {
    return `<p data-runtime-probe="none">No runtime probe yet. Probe the coding runtime to read its version and trust.</p>`;
  }
  const probe = runtime.probe;
  if (!probe) {
    return `<p data-runtime-probe="none">The daemon reported no probe receipt for ${escapeHtml(runtime.activeRuntime)}.</p>`;
  }
  return [
    `<dl data-runtime-probe="true" data-probe-status="${escapeHtml(probe.status)}" data-probe-trust="${escapeHtml(probe.trust)}">`,
    `<dt>Installed</dt><dd data-probe-installed="${probe.installed ? "true" : "false"}">${probe.installed ? "yes" : "no"}</dd>`,
    `<dt>Version</dt><dd data-probe-version>${escapeHtml(probe.version ?? "unknown")}</dd>`,
    `<dt>ACP</dt><dd data-probe-acp="${probe.supportsAcp ? "true" : "false"}">${probe.supportsAcp ? "supported" : "missing"}</dd>`,
    `<dt>Trust</dt><dd data-probe-trust-value>${escapeHtml(probe.trust)}</dd>`,
    `<dt>Status</dt><dd data-probe-status-value>${escapeHtml(probe.status)}</dd>`,
    `<dt>Gate</dt><dd data-probe-gate>${escapeHtml(probe.gateReason)}</dd>`,
    `</dl>`,
    probe.message.length > 0 ? `<p data-probe-message role="status">${escapeHtml(probe.message)}</p>` : "",
    runtime.binaryPath === null
      ? ""
      : `<p data-probe-binary>Binary: <code>${escapeHtml(runtime.binaryPath)}</code></p>`,
  ].join("");
}

function renderProviderKey(runtime: RuntimeSnapshotSection | null): string {
  if (!runtime) {
    return `<p data-provider="unknown" role="status">Provider key: not checked yet. Probe the coding runtime to check it.</p>`;
  }
  const auth = runtime.auth;
  if (!auth || !auth.signedIn) {
    return `<p data-provider="none" data-auth-source="none" role="status">No provider connected.</p>`;
  }
  return `<p data-provider="connected" data-auth-source="${escapeHtml(auth.source)}">Provider: ${escapeHtml(auth.provider ?? "unknown")} (key ${escapeHtml(auth.source)})</p>`;
}

function renderSessions(runtime: RuntimeSnapshotSection | null): string {
  const sessions = runtime?.activeSessions ?? [];
  if (sessions.length === 0) {
    return `<p data-sessions="0">No coding sessions running.</p>`;
  }
  const items = sessions
    .map(
      (session) =>
        `<li data-session-id="${escapeHtml(session.sessionId)}" data-session-task="${escapeHtml(session.taskId)}">${escapeHtml(session.sessionId)} · ${escapeHtml(session.taskId)} · ${escapeHtml(session.status)} (${escapeHtml(session.mode)}, pid ${String(session.pid)})</li>`,
    )
    .join("");
  return [
    `<p data-sessions="${String(sessions.length)}">${String(sessions.length)} coding session${sessions.length === 1 ? "" : "s"} running</p>`,
    `<ul aria-label="Coding sessions">${items}</ul>`,
  ].join("");
}
