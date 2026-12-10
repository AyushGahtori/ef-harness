/**
 * The Reef panel's four views (Wave 4, P2.4): Reef (the stage beside the Swarm side panel), Swarm (the side panel
 * alone), Office and Board. The choice is kept per project, so a panel reopened for a project comes back to the view
 * it last showed there.
 *
 * Pure apart from the storage it is given, so the keyboard rules and the persistence are tested without a DOM.
 */

export const REEF_VIEW_IDS = ["reef", "swarm", "office", "board"] as const;
export type ReefViewId = (typeof REEF_VIEW_IDS)[number];

export const REEF_VIEW_LABELS: Readonly<Record<ReefViewId, string>> = {
  reef: "Reef",
  swarm: "Swarm",
  office: "Office",
  board: "Board",
};

export const DEFAULT_REEF_VIEW: ReefViewId = "reef";
/** The views that live outside the Reef panel: Office and Board are other shell surfaces. */
export const CENTER_REEF_VIEWS: ReadonlySet<ReefViewId> = new Set<ReefViewId>(["office", "board"]);

export function isReefViewId(value: unknown): value is ReefViewId {
  return typeof value === "string" && (REEF_VIEW_IDS as readonly string[]).includes(value);
}

/**
 * The view a tab key moves the selection to, or null when the key is not one of the tab keys. ArrowRight and ArrowLeft
 * wrap around; Home and End go to the first and last view (WAI-ARIA tabs).
 */
export function reefViewForKey(current: ReefViewId, key: string): ReefViewId | null {
  const count = REEF_VIEW_IDS.length;
  const index = REEF_VIEW_IDS.indexOf(current);
  switch (key) {
    case "ArrowRight":
      return REEF_VIEW_IDS[(index + 1) % count] ?? DEFAULT_REEF_VIEW;
    case "ArrowLeft":
      return REEF_VIEW_IDS[(index - 1 + count) % count] ?? DEFAULT_REEF_VIEW;
    case "Home":
      return REEF_VIEW_IDS[0] ?? DEFAULT_REEF_VIEW;
    case "End":
      return REEF_VIEW_IDS[count - 1] ?? DEFAULT_REEF_VIEW;
    default:
      return null;
  }
}

export const REEF_VIEW_STORAGE_PREFIX = "ef-harness.reef-view.";

/** The storage key of a project's last view. */
export function reefViewStorageKey(projectId: string): string {
  return `${REEF_VIEW_STORAGE_PREFIX}${projectId}`;
}

/** The part of `Storage` the view reads and writes. A throwing storage (quota, privacy mode) falls back to the default. */
export interface ReefViewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The last view a project showed; the default for no project, no storage, a stored value that is not a view, or an error. */
export function readReefView(storage: ReefViewStorage | null, projectId: string | null): ReefViewId {
  if (storage === null || projectId === null) return DEFAULT_REEF_VIEW;
  try {
    const raw = storage.getItem(reefViewStorageKey(projectId));
    return isReefViewId(raw) ? raw : DEFAULT_REEF_VIEW;
  } catch {
    return DEFAULT_REEF_VIEW;
  }
}

export function writeReefView(storage: ReefViewStorage | null, projectId: string | null, view: ReefViewId): void {
  if (storage === null || projectId === null) return;
  try {
    storage.setItem(reefViewStorageKey(projectId), view);
  } catch {
    // The choice still holds for this session; only the memory across reloads is lost.
  }
}

/** The page's own localStorage, when there is one (the renderer runs in Chromium; tests pass a double or null). */
export function browserReefViewStorage(): ReefViewStorage | null {
  try {
    const candidate = (globalThis as { localStorage?: ReefViewStorage }).localStorage;
    return candidate ?? null;
  } catch {
    return null;
  }
}

/**
 * The selected view, and the project it belongs to. A change of selection or of project notifies the listeners; the
 * switcher and the swarm view read it through `subscribe`, and the shell repaints when it changes.
 */
export class ReefViewStore {
  private view: ReefViewId = DEFAULT_REEF_VIEW;
  private projectId: string | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: ReefViewStorage | null = null) {}

  getView(): ReefViewId {
    return this.view;
  }

  getProjectId(): string | null {
    return this.projectId;
  }

  /** Follows a project: its own last view is loaded (the default for a project never seen, or for no project). */
  setProject(projectId: string | null): void {
    if (projectId === this.projectId) return;
    this.projectId = projectId;
    this.view = readReefView(this.storage, projectId);
    this.emit();
  }

  /** Selects a view and remembers it for the current project. Selecting the view already shown changes nothing. */
  select(view: ReefViewId): void {
    if (view === this.view) return;
    this.view = view;
    writeReefView(this.storage, this.projectId, view);
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
