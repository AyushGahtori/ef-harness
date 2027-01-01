/**
 * Brand R18: EF Center takes the app's own theme colours, so it matches every theme and not only light or dark. The
 * window part reads them from the app's page and sends them with the light or dark mode.
 */
export interface HostTheme {
  readonly mode: "light" | "dark";
  /** EF Center colour name (the part after `--efd-`) to a CSS colour. */
  readonly colors: Readonly<Record<string, string>>;
  /** The app's Reduce motion setting, already resolved against the system's: EF Center keeps its creatures still. */
  readonly still: boolean;
}

/** The app's theme variable behind each EF Center colour. */
export const HOST_COLOR_SOURCES: Readonly<Record<string, string>> = {
  bg: "--v2-background-bg-base",
  "bg-elevated": "--v2-background-bg-layer-01",
  "bg-card": "--v2-background-bg-layer-01",
  "bg-card-hover": "--v2-background-bg-layer-02",
  "bg-inset": "--v2-background-bg-deep",
  border: "--v2-border-border-muted",
  "border-strong": "--v2-border-border-base",
  text: "--v2-text-text-base",
  "text-muted": "--v2-text-text-muted",
  "text-dim": "--v2-text-text-faint",
  cyan: "--v2-text-text-accent",
  blue: "--v2-state-fg-info",
  emerald: "--v2-state-fg-success",
  amber: "--v2-state-fg-warning",
  rose: "--v2-state-fg-danger",
};

/** Reads the colours the app's page has now; a variable the theme does not set is left out. */
export function readHostColors(read: (variable: string) => string): Record<string, string> {
  const colors: Record<string, string> = {};
  for (const [name, variable] of Object.entries(HOST_COLOR_SOURCES)) {
    const value = read(variable).trim();
    if (value) colors[name] = value;
  }
  return colors;
}

/** The few page things used here: this file is also compiled without the DOM types. */
interface Page {
  readonly document: { readonly documentElement: { getAttribute(name: string): string | null }; readonly head: object };
  getComputedStyle(element: object): { getPropertyValue(name: string): string };
  MutationObserver: new (run: () => void) => { observe(target: object, options: object): void; disconnect(): void };
}

/**
 * Calls `send` with the app's theme now and again whenever the app restyles its page (another theme, or light and
 * dark). Returns the stop function. Does nothing outside a browser page.
 */
export function watchHostTheme(mode: () => "light" | "dark", send: (theme: HostTheme) => void): () => void {
  const page = globalThis as unknown as Partial<Page>;
  const { document, getComputedStyle, MutationObserver } = page;
  if (!document || !getComputedStyle || !MutationObserver) return () => undefined;
  let last = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const publish = (): void => {
    const style = getComputedStyle(document.documentElement);
    const theme: HostTheme = { mode: mode(), colors: readHostColors((name) => style.getPropertyValue(name)), still: document.documentElement.getAttribute("data-motion") === "reduce" };
    const key = JSON.stringify(theme);
    if (key === last) return;
    last = key;
    send(theme);
  };
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(publish, 50);
  });
  observer.observe(document.documentElement, { attributes: true });
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  publish();
  return () => {
    clearTimeout(timer);
    observer.disconnect();
  };
}
