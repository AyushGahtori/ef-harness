import { parseSelectTarget, type SelectTarget } from "../chat-target.js";

/**
 * The Preview's pick, from the guest page to the EF host (P1.3). The Preview is a `<webview>` in the Preview panel's
 * page, and a webview guest is its own top frame, so a `postMessage` to the parent never reaches the host. The chain:
 *
 * 1. The guest preload (`PREVIEW_GUEST_PRELOAD_CJS`, in `preload.ts`) exposes `window.__efPickSend` in the guest's main
 *    world. The picker script (`apps/renderer/src/preview/point-to-fix/injection-script.ts`) calls it for a click.
 * 2. It sends the pick on `PREVIEW_PICK_CHANNEL` with `ipcRenderer.send`.
 * 3. The Electron-main part (`main.ts`) receives it with `ipcMain.on`. The sender is the guest, whose `hostWebContents`
 *    is the Preview panel's embed; only a guest of a Preview embed this plugin created is accepted.
 * 4. `pickToSelectTarget` turns the pick into a `preview_element` target, or drops it.
 *
 * This module is pure (no Electron import) so the chain can be tested with fake senders.
 */

export const PREVIEW_PICK_CHANNEL = "ef-preview-pick";

/** Who a Preview embed belongs to: the project it shows and the window that holds it. */
export interface PreviewOwner {
  readonly projectId: string | null;
  readonly windowId: number;
}

/** The web preferences the Preview guest is allowed to have. The page's own asks are overwritten, not honoured. */
export interface GuestPreferences {
  preload?: string;
  contextIsolation?: boolean;
  sandbox?: boolean;
  nodeIntegration?: boolean;
  nodeIntegrationInSubFrames?: boolean;
}

/**
 * Forces the guest's preferences: our guest preload, an isolated and sandboxed page, and no Node integration. The
 * `will-attach-webview` listener calls it with the object Electron will use for the guest.
 */
export function enforceGuestPreferences(prefs: GuestPreferences, guestPreloadPath: string): void {
  prefs.preload = guestPreloadPath;
  prefs.contextIsolation = true;
  prefs.sandbox = true;
  prefs.nodeIntegration = false;
  prefs.nodeIntegrationInSubFrames = false;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** The first value that is a non-blank string, or "" when none is. */
function firstText(...values: readonly unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return "";
}

/**
 * The file and line of the element, from its `data-ef-source` (`src/App.tsx:12:4`) or, when that is absent, from the
 * React fiber's debug source. A place that does not parse gives no file and no line.
 */
function sourcePlace(source: unknown, fiber: unknown): { filePath?: string; line?: number } {
  if (typeof source === "string") {
    const match = /^(.+):(\d+):\d+$/.exec(source.trim());
    const file = match?.[1];
    const line = match?.[2];
    if (file !== undefined && line !== undefined) return { filePath: file, line: Number(line) };
  }
  if (isRecord(fiber) && typeof fiber.fileName === "string" && typeof fiber.lineNumber === "number") {
    return { filePath: fiber.fileName, line: fiber.lineNumber };
  }
  return {};
}

/**
 * A Preview pick as the guest sends it, turned into a target. Only a click on an element is a selection: a hover, a
 * drag gap, or an escape is not. A pick with no usable DOM path is dropped; `parseSelectTarget` bounds every field.
 */
export function pickToSelectTarget(raw: unknown): SelectTarget | null {
  if (!isRecord(raw)) return null;
  if (raw.type !== "ef-pick-result" || raw.gesture !== "click") return null;
  const selector = typeof raw.domPath === "string" ? raw.domPath : "";
  return parseSelectTarget({
    kind: "preview_element",
    id: selector,
    label: firstText(raw.name, raw.text, selector),
    selector,
    route: raw.route,
    ...sourcePlace(raw.source, raw.fiberSource),
  });
}

/** The sender shape the handler reads: a guest whose host is the Preview embed. */
export interface PickSender {
  readonly hostWebContents?: { readonly id: number } | null;
}

/**
 * The `ipcMain` listener for `PREVIEW_PICK_CHANNEL`. `owners` maps an embed's WebContents id to the project and window it
 * shows. A pick from a sender that no Preview embed owns is dropped, and so is a pick that is not a valid selection.
 */
export function previewPickHandler(
  owners: ReadonlyMap<number, PreviewOwner>,
  emit: (owner: PreviewOwner, target: SelectTarget) => void,
): (event: { readonly sender: PickSender }, raw: unknown) => void {
  return (event, raw) => {
    const host = event.sender.hostWebContents;
    if (!host) return;
    const owner = owners.get(host.id);
    if (!owner) return;
    const target = pickToSelectTarget(raw);
    if (!target) return;
    emit(owner, target);
  };
}
