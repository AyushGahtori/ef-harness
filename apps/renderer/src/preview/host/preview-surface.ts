import type { RuntimeSnapshotSection } from "@ef-harness/shared-contracts";
import { escapeHtml } from "../../app/escape.js";
import { previewPartition } from "./partition.js";

export const NO_PREVIEW_MESSAGE = "No preview yet — a preview appears after a build lands";
export const PREVIEW_TITLE = "Live Preview";

export interface PreviewSurfaceInput {
  readonly projectId: string;
  readonly runtime: RuntimeSnapshotSection | null;
  /** Absolute URL the daemon serves the built app from; null while no preview is running. */
  readonly previewUrl: string | null;
}

export interface PreviewSurfaceModel {
  readonly live: boolean;
  readonly attributes: Readonly<Record<string, string>>;
  readonly markup: string;
}

/**
 * Preview tab body.
 *
 * Without a published preview URL the tab says so instead of mounting a webview at a
 * placeholder address, and it never reports a webview as mounted. The partition and
 * webview attributes stay on the section so the host has them the moment a URL
 * exists; the coding sessions only ever inform the "pending" note, never liveness.
 */
export function previewSurface(input: PreviewSurfaceInput): PreviewSurfaceModel {
  const partition = previewPartition(input.projectId);
  const url = input.previewUrl === null ? null : httpUrl(input.previewUrl);
  if (url === null) {
    return {
      live: false,
      attributes: {
        "data-partition": partition,
        "data-preview-title": PREVIEW_TITLE,
        "data-webview": "false",
        "data-preview-state": "empty",
      },
      markup: [
        `<p data-preview-empty="true" role="status">${escapeHtml(NO_PREVIEW_MESSAGE)}</p>`,
        pendingNote(input.runtime),
      ].join(""),
    };
  }
  return {
    live: true,
    attributes: {
      "data-partition": partition,
      "data-preview-title": PREVIEW_TITLE,
      "data-webview": "true",
      "data-preview-state": "live",
      "data-preview-url": url,
    },
    markup: [
      `<p data-preview-live="true">Previewing <code>${escapeHtml(url)}</code> in partition <code>${escapeHtml(partition)}</code></p>`,
      `<div data-preserve-slot="preview-webview" data-preview-url="${escapeHtml(url)}" data-partition="${escapeHtml(partition)}"></div>`,
      `<button type="button" data-command="preview-point-to-fix" aria-label="Point to fix">Point to fix</button>`,
      pendingNote(input.runtime),
    ].join(""),
  };
}

function pendingNote(runtime: RuntimeSnapshotSection | null): string {
  const count = runtime?.activeSessions.length ?? 0;
  if (count === 0) return "";
  return `<p data-preview-pending="true">${String(count)} coding session${count === 1 ? "" : "s"} running; the preview appears when a build lands.</p>`;
}

function httpUrl(value: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return parsed.toString();
}
