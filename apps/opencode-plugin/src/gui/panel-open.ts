/**
 * Opening an EF panel in a session's side strip. A panel has one key per session (`${plugin}:${panel}`), so the strip
 * never holds two tabs for it: opening a panel that is already there selects its tab, which is the focus. `/reef` relies
 * on this: asking for the Reef again brings the open one forward.
 *
 * Pure over the two layout calls it makes, so the decision is tested without OpenCode.
 */

export type PanelStateLike = "closed" | "open" | "active" | "visible";

export interface PanelLayout<Session> {
  state(key: string, session: Session): PanelStateLike;
  open(key: string, session: Session, options: { readonly tab: "select" }): void;
}

/** Opens (or focuses) the panel's tab in `session`. Reports whether the tab was added or was already there. */
export function focusOrOpenPanel<Session>(layout: PanelLayout<Session>, key: string, session: Session): "opened" | "focused" {
  const before = layout.state(key, session);
  layout.open(key, session, { tab: "select" });
  return before === "closed" ? "opened" : "focused";
}

/** A request to show a panel: the folder it is for, and the session that asked (`/reef`), when there is one. */
export interface PanelRequest {
  readonly directory: string | null;
  readonly sessionID: string | null;
}

/** A window, as far as panels go: the session it shows and that session's folder. */
export interface WindowSession {
  readonly sessionID: string | null;
  readonly directory: string | null;
}

/**
 * Whether a window shows this panel request. Each window receives every `openPanel` event, so this decides which one
 * acts. A request from a session (`/reef`) belongs to the window that shows that session: two windows on one project
 * each keep their own Reef, and only the asking one focuses it. A request with no session (`/office`, `/board`) goes to
 * every window that shows a session in that folder, as before. A window with no session shows nothing.
 */
export function panelRequestTargetsWindow(request: PanelRequest, window: WindowSession): boolean {
  if (window.sessionID === null) return false;
  if (request.directory !== null && window.directory !== request.directory) return false;
  if (request.sessionID !== null) return window.sessionID === request.sessionID;
  return true;
}

/**
 * Where "Connect a model" leads: the page with the one plain way (System, Connections, paste a key). The settings page
 * starts with a model for each of eight roles, so it is only the fallback when no panel can open.
 */
export function openConnect(openPanel: (panel: "connections") => boolean, openSettings: () => void): void {
  if (!openPanel("connections")) openSettings();
}
