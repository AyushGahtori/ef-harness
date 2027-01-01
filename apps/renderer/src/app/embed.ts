import type { BackendReport } from "../shell/link-state.js";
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

/** The app's Reduce motion setting, sent along with the theme. Null when the message does not say. */
export function readStillMessage(data: unknown): boolean | null {
  if (readThemeMessage(data) === null) return null;
  const still = (data as { still?: unknown }).still;
  return typeof still === "boolean" ? still : null;
}

/** The plugin's report of where the backend start stands, posted by its preload. */
export function readBackendMessage(data: unknown): BackendReport | null {
  if (!data || typeof data !== "object") return null;
  const record = data as { type?: unknown; state?: unknown; step?: unknown; reason?: unknown };
  if (record.type !== "ef-backend" || typeof record.state !== "string") return null;
  const text = (value: unknown): string => (typeof value === "string" ? value.slice(0, 500) : "");
  return { state: record.state, step: text(record.step), reason: text(record.reason) };
}

/** Each app colour, and the variables the Reef panel and the Canvas know it by. */
const COLOR_TARGETS: Readonly<Record<string, readonly [dashboard: string, reef: string | null, canvas: string | null]>> = {
  bg: ["--efd-bg", "--bg", "--ef-bg"],
  "bg-elevated": ["--efd-bg-elevated", "--surface", "--ef-panel"],
  "bg-card": ["--efd-bg-card", null, "--ef-card"],
  "bg-card-hover": ["--efd-bg-card-hover", "--surface-hover", "--ef-card-hover"],
  "bg-inset": ["--efd-bg-inset", null, "--ef-panel-elevated"],
  border: ["--efd-border", "--border", "--ef-border"],
  "border-strong": ["--efd-border-strong", null, "--ef-border-strong"],
  text: ["--efd-text", "--text-1", "--ef-text"],
  "text-muted": ["--efd-text-muted", "--text-2", "--ef-muted"],
  "text-dim": ["--efd-text-dim", "--text-3", null],
  cyan: ["--efd-cyan", null, "--ef-teal"],
  blue: ["--efd-blue", "--blue", "--ef-blue"],
  emerald: ["--efd-emerald", "--green", "--ef-green"],
  amber: ["--efd-amber", "--amber", "--ef-amber"],
  rose: ["--efd-rose", "--red", "--ef-red"],
};

/** Colour functions and hex only: the value goes into a style sheet, so nothing that could close a rule gets in. */
const CSS_COLOR = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z-]+\([0-9a-zA-Z#%.,/ +-]*\)|[a-zA-Z]+)$/;

/**
 * The style sheet that dresses EF Center in the app's theme colours (R18), from the same message as the light or dark
 * mode. Null when the message carries none, so the built-in colours stay.
 */
export function hostColorsCss(data: unknown): string | null {
  if (readThemeMessage(data) === null) return null;
  const colors = (data as { colors?: unknown }).colors;
  if (!colors || typeof colors !== "object") return null;
  const dashboard: string[] = [];
  const reef: string[] = [];
  const canvas: string[] = [];
  for (const [name, targets] of Object.entries(COLOR_TARGETS)) {
    const value = (colors as Record<string, unknown>)[name];
    if (typeof value !== "string" || value.length > 120 || !CSS_COLOR.test(value)) continue;
    dashboard.push(`${targets[0]}: ${value} !important;`);
    if (targets[1]) reef.push(`${targets[1]}: ${value} !important;`);
    if (targets[2]) canvas.push(`${targets[2]}: ${value} !important;`);
  }
  if (dashboard.length === 0) return null;
  return [
    `:root, [data-ef-dashboard] { ${dashboard.join(" ")} }`,
    `.swarm-root { ${reef.join(" ")} }`,
    `.ef-canvas-root { ${canvas.join(" ")} }`,
  ].join("\n");
}

/**
 * The connection to the backend is taken only from this window's own preload. A framed page (the app being previewed)
 * can post to us too, and whoever supplies the port receives everything typed here, keys included.
 */
export function isOwnPortMessage(event: { readonly data: unknown; readonly source: unknown }, self: unknown): boolean {
  return event.data === "ef-port" && event.source === self;
}
