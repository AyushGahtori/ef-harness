import type { PatchSection, StatePatch } from "@ef-harness/shared-contracts";

/** Which parts of the screen an event can change. An event matching nothing here changes no section. */
export function sectionsForEvent(type: string): readonly PatchSection[] {
  if (type === "assumption.recorded") return ["assumptions", "inbox", "auditProof"];
  if (type === "build.install_started" || type === "build.install_completed") return ["work", "auditProof", "board"];
  if (type === "build.landed" || type === "sweep.landed") return ["git", "board", "work", "auditProof"];
  if (type.startsWith("build.") || type === "task.state") {
    return ["board", "work", "runtime", "governor", "inbox", "project", "git", "auditProof"];
  }
  if (type.startsWith("pipeline.") || type.startsWith("planning.")) return ["project", "work", "plan", "planPreview", "inbox"];
  if (type.startsWith("spend.") || type.startsWith("budget.")) return ["models"];
  if (type === "runtime.probed") return ["runtime"];
  if (type.startsWith("brownfield.")) return ["xray"];
  if (type.startsWith("combination.")) return ["combination"];
  if (type.startsWith("steering.")) return ["steering", "inbox", "board"];
  return [];
}

export interface SectionPublisherOptions {
  /** Builds one section for one project; `undefined` when it cannot be built now. */
  readonly build: (projectId: string, section: PatchSection) => unknown;
  readonly publish: (patch: StatePatch) => void;
  readonly intervalMs?: number;
  /** A second look this long after the last change, for flags that flip just after their last event. */
  readonly settleMs?: number;
}

/**
 * Collects changed sections and sends them at most every `intervalMs`, and only when the value really differs from
 * the last one sent. An idle project therefore sends nothing.
 */
export class SectionPublisher {
  private readonly dirty = new Map<string, Set<PatchSection>>();
  private readonly settling = new Map<string, Set<PatchSection>>();
  private readonly sent = new Map<string, string>();
  private readonly revisions = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private tail: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly options: SectionPublisherOptions) {}

  mark(projectId: string, sections: readonly PatchSection[]): void {
    if (this.disposed || projectId.length === 0 || sections.length === 0) return;
    add(this.dirty, projectId, sections);
    add(this.settling, projectId, sections);
    this.timer ??= this.after(this.options.intervalMs ?? 250, () => {
      this.timer = null;
      void this.flush();
    });
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = this.after(this.options.settleMs ?? 2_000, () => {
      this.settleTimer = null;
      for (const [id, set] of this.settling) add(this.dirty, id, [...set]);
      this.settling.clear();
      void this.flush();
    });
  }

  /** Sends what is dirty now. Flushes run one after another, so an older value never overtakes a newer one. */
  flush(): Promise<void> {
    this.tail = this.tail.then(() => this.send());
    return this.tail;
  }

  /** The revision of every section of a project, for a full snapshot. */
  revisionsFor(projectId: string): Partial<Record<PatchSection, number>> {
    const prefix = `${projectId}\n`;
    const out: Partial<Record<PatchSection, number>> = {};
    for (const [key, rev] of this.revisions) {
      if (key.startsWith(prefix)) out[key.slice(prefix.length) as PatchSection] = rev;
    }
    return out;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.timer = null;
    this.settleTimer = null;
    this.dirty.clear();
    this.settling.clear();
  }

  private after(ms: number, run: () => void): ReturnType<typeof setTimeout> {
    const handle = setTimeout(run, ms);
    handle.unref?.();
    return handle;
  }

  private async send(): Promise<void> {
    const pending = [...this.dirty];
    this.dirty.clear();
    for (const [projectId, sections] of pending) {
      for (const section of sections) {
        let value: unknown;
        try {
          value = await this.options.build(projectId, section);
        } catch {
          continue;
        }
        if (this.disposed) return;
        if (value === undefined) continue;
        const key = `${projectId}\n${section}`;
        const encoded = JSON.stringify(value);
        if (this.sent.get(key) === encoded) continue;
        this.sent.set(key, encoded);
        const rev = (this.revisions.get(key) ?? 0) + 1;
        this.revisions.set(key, rev);
        this.options.publish({ projectId, section, rev, value });
      }
    }
  }
}

function add(target: Map<string, Set<PatchSection>>, projectId: string, sections: readonly PatchSection[]): void {
  const set = target.get(projectId) ?? new Set<PatchSection>();
  for (const section of sections) set.add(section);
  target.set(projectId, set);
}
