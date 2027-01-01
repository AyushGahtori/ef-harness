/**
 * Which embeds the main part holds: one per window, panel and project. A second request for the same key returns the
 * same embed, so a panel that closes and opens again keeps its page. Pure bookkeeping, so it is tested without Electron.
 */
export interface EmbedHandle {
  readonly id: string;
  dispose(): void;
  setTheme(theme: "light" | "dark", colors?: Readonly<Record<string, string>>, still?: boolean): void;
  setBackend?(backend: { state: string; step: string; reason: string }): void;
}

export interface EmbedKey {
  readonly window: number;
  readonly panel: string;
  readonly projectId: string | null;
}

export function embedKey(key: EmbedKey): string {
  return `${key.window}:${key.panel}:${key.projectId ?? "-"}`;
}

/** At most this many live pages per window; the least recently used one goes first. */
export const MAX_EMBEDS_PER_WINDOW = 12;

export class EmbedRegistry<H extends EmbedHandle = EmbedHandle> {
  private readonly byKey = new Map<string, { handle: H; window: number; usedAt: number }>();
  private clock = 0;

  constructor(private readonly limit = MAX_EMBEDS_PER_WINDOW) {}

  /** The embed for `key`, created with `create` the first time. */
  open(key: EmbedKey, create: () => H): H {
    const name = embedKey(key);
    const found = this.byKey.get(name);
    this.clock += 1;
    if (found) {
      found.usedAt = this.clock;
      return found.handle;
    }
    const handle = create();
    this.byKey.set(name, { handle, window: key.window, usedAt: this.clock });
    this.trim(key.window);
    return handle;
  }

  release(key: EmbedKey): boolean {
    const name = embedKey(key);
    const found = this.byKey.get(name);
    if (!found) return false;
    this.byKey.delete(name);
    found.handle.dispose();
    return true;
  }

  /** A window closed: its embeds go with it. */
  releaseWindow(window: number): number {
    let count = 0;
    for (const [name, entry] of [...this.byKey]) {
      if (entry.window !== window) continue;
      this.byKey.delete(name);
      entry.handle.dispose();
      count += 1;
    }
    return count;
  }

  forWindow(window: number): H[] {
    return [...this.byKey.values()].filter((entry) => entry.window === window).map((entry) => entry.handle);
  }

  get size(): number {
    return this.byKey.size;
  }

  disposeAll(): void {
    for (const entry of this.byKey.values()) entry.handle.dispose();
    this.byKey.clear();
  }

  private trim(window: number): void {
    const mine = [...this.byKey].filter(([, entry]) => entry.window === window);
    if (mine.length <= this.limit) return;
    mine.sort((a, b) => a[1].usedAt - b[1].usedAt);
    for (const [name, entry] of mine.slice(0, mine.length - this.limit)) {
      this.byKey.delete(name);
      entry.handle.dispose();
    }
  }
}
