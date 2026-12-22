import { isCenterTabId, type CenterTabId, type ResolvedThemeName } from "../shell/types.js";

/**
 * Embed mode (fusion plan section 5 D8, renderer change R1): `index.html?embed=1&tab=office&project=<id>`.
 *
 * OpenCode's GUI plugin hosts each EF surface in its own side panel (a WebContentsView). The panel already has
 * OpenCode's chat, top bar and composer around it, so an embedded page mounts only the requested `CENTER_TABS`
 * slot, pinned to one EF project, in OpenCode's light or dark theme.
 */
export interface EmbedParams {
  readonly tab: CenterTabId;
  /** The EF project the panel shows; null follows harnessd's foreground project. */
  readonly projectId: string | null;
  readonly theme: ResolvedThemeName | null;
}

const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Reads embed mode from a page's query string; null when the page is the full desktop shell. */
export function parseEmbedParams(search: string): EmbedParams | null {
  const query = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (query.get("embed") !== "1") return null;
  // EF Center opens on Now; a panel that names a tab gets that tab.
  const rawTab = query.get("tab") ?? "now";
  const tab = rawTab === "center" ? "now" : rawTab;
  if (!isCenterTabId(tab)) return null;
  const project = query.get("project");
  const theme = query.get("theme");
  return {
    tab,
    projectId: project !== null && PROJECT_ID.test(project) ? project : null,
    theme: theme === "dark" || theme === "light" ? theme : null,
  };
}

/** The URL an embed loads: the renderer's `index.html` with the embed query. */
export function embedSearch(params: EmbedParams): string {
  const query = new URLSearchParams({ embed: "1", tab: params.tab });
  if (params.projectId !== null) query.set("project", params.projectId);
  if (params.theme !== null) query.set("theme", params.theme);
  return `?${query.toString()}`;
}

/**
 * Theme updates from the host. The plugin's preload posts `{ type: "ef-theme", theme: "dark" }` into the page when
 * OpenCode's appearance changes, so an open panel follows without a reload.
 */
export function readThemeMessage(data: unknown): ResolvedThemeName | null {
  if (!data || typeof data !== "object") return null;
  const record = data as { type?: unknown; theme?: unknown };
  if (record.type !== "ef-theme") return null;
  return record.theme === "dark" || record.theme === "light" ? record.theme : null;
}

/**
 * The connection to the backend is taken only from this window's own preload. A framed page (the app being previewed)
 * can post to us too, and whoever supplies the port receives everything typed here, keys included.
 */
export function isOwnPortMessage(event: { readonly data: unknown; readonly source: unknown }, self: unknown): boolean {
  return event.data === "ef-port" && event.source === self;
}
