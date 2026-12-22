// Connections answers at once with what is already known, then each tool's check fills in as it ends.
import type { CliProbeSnapshot, SubscriptionCliId } from "./cli-command-catalog.js";

/** A tool whose check has not ended yet, or ended without an answer. */
export type CliCard = Omit<CliProbeSnapshot, "status"> & { readonly status: CliProbeSnapshot["status"] | "checking" | "check_failed" };

export interface ProbeSet<Local, Models> {
  readonly ids: readonly SubscriptionCliId[];
  readonly placeholder: (id: SubscriptionCliId) => CliCard;
  readonly cli: (id: SubscriptionCliId) => Promise<CliProbeSnapshot>;
  readonly local: () => Promise<Local>;
  readonly models: () => Promise<Models>;
}

export interface QuickProbes<Local, Models> {
  readonly clis: readonly CliCard[];
  readonly local: Local | null;
  readonly models: Models | null;
  /** What is still being checked: tool ids, plus "local". */
  readonly checking: readonly string[];
}

export class ProbeCache<Local, Models> {
  private readonly cards = new Map<SubscriptionCliId, CliCard>();
  private readonly running = new Set<string>();
  private local: Local | null = null;
  private models: Models | null = null;

  /** Called as each tool's own check ends, so the screen can take that result at once. Not for the other checks:
   *  one that fails is started again on the next read, and telling the screen would make it read again for ever. */
  onSettled: (() => void) | null = null;

  constructor(private readonly timeoutMs = 15_000) {}

  /** Never waits. With `refresh`, or when something was never checked, it starts checks that are not already running. */
  read(probes: ProbeSet<Local, Models>, refresh: boolean): QuickProbes<Local, Models> {
    for (const id of probes.ids) {
      if (refresh || !this.cards.has(id)) this.start(id, () => probes.cli(id), (card) => this.cards.set(id, card), (reason) => {
        this.cards.set(id, { ...(this.cards.get(id) ?? probes.placeholder(id)), status: "check_failed", authDetail: reason, probedAt: Date.now() });
      });
    }
    if (refresh || this.local === null) this.start("local", probes.local, (value) => (this.local = value), () => {});
    if (refresh || this.models === null) this.start("models", probes.models, (value) => (this.models = value), () => {});
    return {
      clis: probes.ids.map((id) => this.cards.get(id) ?? probes.placeholder(id)),
      local: this.local,
      models: this.models,
      checking: [...this.running].filter((key) => key !== "models"),
    };
  }

  private start<T>(key: string, run: () => Promise<T>, keep: (value: T) => void, failed: (reason: string) => void): void {
    if (this.running.has(key)) return;
    this.running.add(key);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The check took too long.")), this.timeoutMs);
      timer.unref?.();
    });
    void Promise.race([run(), limit])
      .then(keep, (error: unknown) => failed(error instanceof Error ? error.message : "The check failed."))
      .finally(() => {
        clearTimeout(timer);
        this.running.delete(key);
        if (key === "local" || key === "models") return;
        try {
          this.onSettled?.();
        } catch {
          // Telling the screen failed; it still reads again by itself.
        }
      });
  }
}
