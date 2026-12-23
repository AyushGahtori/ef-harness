import crypto from "node:crypto";
import type { ActionForms, FormFieldSpec, FormReply } from "./action-forms.js";
import type { HarnessdClient } from "./harnessd/client.js";
import type { PluginLog } from "./log.js";

/**
 * `/undo` (MUST 9a). Three steps, each a native form or a read: pick a merged feature (`undo.list`), read what removing it
 * would do (`undo.preview`, read-only), then confirm (`undo.execute` with `confirmed: true`). Nothing is removed until the
 * confirm form's Undo is clicked. A feature other features depend on is never offered for undo; a feature with a build
 * task working on it is not offered until the build is paused.
 */

export const UNDO_ACTION = "Undo this feature";
export const UNDO_TOGETHER = "undo_together";
export const KEEP_ACTION = "Keep it";
export const CANCEL_PICK = "cancel";
export const NOTHING_TO_UNDO = "Nothing to undo: no merged feature is active in this project.";

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

export interface UndoFeature {
  readonly featureId: string;
  readonly title: string;
  readonly mergeSha: string;
  readonly undoable: boolean;
}

export interface UndoPreviewView {
  readonly featureId: string;
  readonly title: string;
  readonly hardDependents: readonly string[];
  readonly inFlight: boolean;
  readonly filesToRemove: readonly string[];
  readonly routesToRemove: readonly string[];
  readonly testsToRemove: readonly string[];
  readonly sharedHelpers: readonly string[];
  readonly sharedTables: readonly string[];
  readonly transfers: readonly { readonly path: string; readonly fromFeatureId: string; readonly toFeatureId: string }[];
}

/** Undoable features from `undo.list`. Anything the daemon marks as not undoable is left out, with its reason dropped. */
export function undoableFeatures(listing: unknown): UndoFeature[] {
  const features = Array.isArray(rec(listing).features) ? (rec(listing).features as unknown[]) : [];
  return features
    .map((item) => rec(item))
    .filter((item) => item.undoable === true && typeof item.featureId === "string")
    .map((item) => ({
      featureId: String(item.featureId),
      title: typeof item.title === "string" && item.title.trim().length > 0 ? item.title : String(item.featureId),
      mergeSha: typeof item.mergeSha === "string" ? item.mergeSha : "",
      undoable: true,
    }));
}

/** The preview from `undo.preview`, or null when the answer is not a preview. */
export function readPreview(value: unknown): UndoPreviewView | null {
  const body = rec(value);
  if (typeof body.featureId !== "string") return null;
  const transfers = Array.isArray(body.transfers)
    ? body.transfers.map(rec).filter((item) => typeof item.path === "string")
        .map((item) => ({ path: String(item.path), fromFeatureId: String(item.fromFeatureId ?? ""), toFeatureId: String(item.toFeatureId ?? "") }))
    : [];
  return {
    featureId: body.featureId,
    title: typeof body.title === "string" ? body.title : body.featureId,
    hardDependents: strings(body.hardDependents),
    inFlight: body.inFlight === true,
    filesToRemove: strings(body.filesToRemove),
    routesToRemove: strings(body.routesToRemove),
    testsToRemove: strings(body.testsToRemove),
    sharedHelpers: strings(body.sharedHelpers),
    sharedTables: strings(body.sharedTables),
    transfers,
  };
}

/** Whether Undo may be offered for this preview: no feature depends on it, and no build task is working on it. */
export function canUndo(preview: UndoPreviewView): boolean {
  return preview.hardDependents.length === 0 && !preview.inFlight;
}

const listed = (items: readonly string[], max = 8): string => {
  if (items.length === 0) return "none";
  const shown = items.slice(0, max).join(", ");
  return items.length > max ? `${shown}, and ${items.length - max} more` : shown;
};

/** The confirmation text: what goes, what stays because other features use it, and why Undo may be unavailable. */
export function confirmText(preview: UndoPreviewView): string {
  const lines = [
    `Removes: files ${listed(preview.filesToRemove)}; routes ${listed(preview.routesToRemove)}; tests ${listed(preview.testsToRemove)}.`,
    `Kept because other features still use them: ${listed([...preview.sharedHelpers, ...preview.sharedTables])}.`,
  ];
  if (preview.transfers.length > 0) {
    lines.push(`Handed to the feature that still needs them: ${listed(preview.transfers.map((t) => `${t.path} (to ${t.toFeatureId})`))}.`);
  }
  if (preview.inFlight) lines.push("A build task is working on this feature right now. Pause the build, then run /undo again.");
  if (preview.hardDependents.length > 0) {
    lines.push(
      `Other features use this one (${listed(preview.hardDependents)}). "Undo this feature" alone is not offered; "Undo together" removes it and those features in one step, or keep it.`,
    );
  }
  return lines.join(" ");
}

export interface UndoHost {
  readonly client: HarnessdClient;
  readonly forms: ActionForms;
  readonly log: PluginLog;
  say(sessionID: string, text: string): Promise<void>;
}

/** Undo changes the build's branch, not the person's folder. */
const THEN_LAND = "Say /land to bring your folder up to date.";

export class UndoFlow {
  constructor(private readonly host: UndoHost) {}

  /** `/undo`: a pick form, or the nothing-to-undo message. Returns the text the command posts. */
  async start(sessionID: string): Promise<string> {
    const features = undoableFeatures(await this.host.client.call("undo.list", {}, { timeoutMs: 30_000 }));
    if (features.length === 0) return NOTHING_TO_UNDO;
    const field: FormFieldSpec = {
      key: "decision",
      type: "string",
      title: "Which feature should EF Undo remove?",
      description: "Only merged features that are still active are listed. You see exactly what goes before anything changes.",
      required: true,
      custom: false,
      options: [
        ...features.map((feature) => ({
          value: feature.featureId,
          label: feature.title,
          ...(feature.mergeSha ? { description: `Merged at ${feature.mergeSha.slice(0, 7)}` } : {}),
        })),
        { value: CANCEL_PICK, label: "Cancel", description: "Leave everything as it is" },
      ],
    };
    await this.host.forms.open(
      { sessionID, title: "Undo a feature", metadata: { kind: "ef.undo_pick" }, fields: [field] },
      (reply) => this.afterPick(sessionID, reply),
    );
    return "Pick the feature to undo below. Nothing changes until you confirm.";
  }

  private async afterPick(sessionID: string, reply: FormReply): Promise<void> {
    if (reply.decision === CANCEL_PICK || reply.decision.length === 0) {
      await this.host.say(sessionID, "Nothing was undone.");
      return;
    }
    await this.confirm(sessionID, reply.decision);
  }

  /** The preview is read-only: it changes nothing, and the confirm form is the only way to run the undo. */
  private async confirm(sessionID: string, featureId: string): Promise<void> {
    const preview = readPreview(await this.host.client.call("undo.preview", { featureId }, { timeoutMs: 60_000 }));
    if (!preview) {
      await this.host.say(sessionID, "EF could not read what undoing this feature would change. Nothing was undone.");
      return;
    }
    const undo = canUndo(preview);
    const together = preview.hardDependents.length > 0 && !preview.inFlight;
    const options = [
      ...(undo ? [{ value: UNDO_ACTION, label: UNDO_ACTION, description: "Remove what is listed above" }] : []),
      ...(together
        ? [
            {
              value: UNDO_TOGETHER,
              label: `Undo together (${String(1 + preview.hardDependents.length)} features)`,
              description: "Remove this feature and the features that use it, in one step",
            },
          ]
        : []),
      { value: KEEP_ACTION, label: KEEP_ACTION, description: "Leave the feature in place" },
    ];
    await this.host.forms.open(
      {
        sessionID,
        title: `Undo ${preview.title}?`,
        metadata: { kind: "ef.undo_confirm", featureId: preview.featureId },
        fields: [
          {
            key: "decision",
            type: "string",
            title: `Undo ${preview.title}?`,
            description: confirmText(preview),
            required: true,
            default: KEEP_ACTION,
            custom: false,
            options,
          },
        ],
      },
      (reply) => this.afterConfirm(sessionID, preview, reply),
    );
  }

  /** Runs only on the confirm form's Undo. The reply is consumed before this runs, so a double click runs it once. */
  private async afterConfirm(sessionID: string, preview: UndoPreviewView, reply: FormReply): Promise<void> {
    // "Undo together" is offered only when other features use this one and the build is not working on it.
    const together = reply.decision === UNDO_TOGETHER && preview.hardDependents.length > 0 && !preview.inFlight;
    if (reply.decision !== UNDO_ACTION && !together) {
      await this.host.say(sessionID, `Kept ${preview.title}. Nothing was removed.`);
      return;
    }
    const result = rec(
      await this.host.client.call(
        "undo.execute",
        { featureId: preview.featureId, confirmed: true, ...(together ? { includeDependents: true } : {}) },
        { opId: `gui-undo-${crypto.randomUUID()}`, timeoutMs: 300_000 },
      ),
    );
    if (result.ok !== true || result.undone !== true) {
      const reason = typeof result.reason === "string" ? result.reason : "the daemon did not run the undo";
      await this.host.say(sessionID, `Undo did not run: ${reason}. Nothing was removed.`);
      return;
    }
    if (together) {
      const others = preview.hardDependents.length;
      await this.host.say(
        sessionID,
        `Undid ${preview.title} together with ${String(others)} feature${others === 1 ? "" : "s"} that used it. ${THEN_LAND}`,
      );
      return;
    }
    const removed = preview.filesToRemove.length;
    const kept = preview.sharedHelpers.length + preview.sharedTables.length;
    await this.host.say(
      sessionID,
      `Undid ${preview.title}. Removed ${removed} file${removed === 1 ? "" : "s"}; kept ${kept} shared piece${kept === 1 ? "" : "s"} that other features use. ${THEN_LAND}`,
    );
  }
}
