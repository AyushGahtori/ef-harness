import { describe, expect, it } from "vitest";
import type { DaemonView } from "../../src/shell/types.js";
import type { SwarmLivePort } from "../../src/swarm/liveSwarmTransport.js";
import { createSwarmRuntime, SWARM_SLOT, SWARM_TICK_MS, type SwarmShellPort } from "../../src/swarm/swarmRuntime.js";
import type { Scheduler } from "../../src/swarm/swarmSource.js";

const SINCE = "swarm.events.since";

/**
 * A named test double for the renderer's LivePreloadPort. It records the JSON-RPC requests the transport posts,
 * and lets the test deliver replies through the same `rpcTaps` hook the real port uses.
 */
class LivePortDouble implements SwarmLivePort {
  projectId: string | null;
  readonly rpcTaps = new Set<(method: string, body: unknown, id: number) => void>();
  readonly sent: { id: number; method: string; params: { projectId: string; afterSeq: number; limit: number } }[] = [];
  /** How many live-event subscriptions the source has opened. A stream that never starts never subscribes. */
  subscriptions = 0;

  constructor(projectId: string | null) {
    this.projectId = projectId;
  }

  postMessage(message: unknown): void {
    this.sent.push(message as LivePortDouble["sent"][number]);
  }

  onMessage(): () => void {
    this.subscriptions += 1;
    return () => undefined;
  }

  /** Delivers a reply the way LivePreloadPort does. The id defaults to the most recent request. */
  reply(method: string, body: unknown, id: number | undefined = this.sent.at(-1)?.id): void {
    for (const tap of [...this.rpcTaps]) tap(method, body, id as number);
  }
}

/**
 * A named test double for the shell's daemon surface: a change subscription and the latest project snapshot.
 */
class ShellDouble implements SwarmShellPort {
  projectInfo: { projectId: string; title: string } | null = null;
  /** The daemon's stream epoch. A new value means the daemon restarted (the runtime resyncs the stream). */
  streamEpoch: string | null = null;
  private readonly listeners = new Set<() => void>();

  readonly daemon = {
    subscribe: (listener: () => void): (() => void) => {
      this.listeners.add(listener);
      return () => {
        this.listeners.delete(listener);
      };
    },
    store: {
      view: (): DaemonView => ({ projectInfo: this.projectInfo, streamEpoch: this.streamEpoch }) as unknown as DaemonView,
    },
  };

  change(projectInfo: { projectId: string; title: string } | null): void {
    this.projectInfo = projectInfo;
    for (const listener of [...this.listeners]) listener();
  }

  /** The daemon came back under a new stream epoch: the shell's daemon view changes and it notifies. */
  restart(streamEpoch: string): void {
    this.streamEpoch = streamEpoch;
    for (const listener of [...this.listeners]) listener();
  }

  subscriberCount(): number {
    return this.listeners.size;
  }
}

/** Retries are not under test here, so a scheduled retry is simply never fired. */
const noRetry: Scheduler = () => () => undefined;
const NOW = 1_750_000_000_000;

function emptyPage(projectId: string): Record<string, unknown> {
  return { projectId, events: [], skipped: [], nextAfterSeq: 0, latestSeq: 0, hasMore: false };
}

describe("swarmRuntime: which project the stream follows", () => {
  it("starts the stream on the live project and asks for its first page", () => {
    const port = new LivePortDouble("p1");
    const runtime = createSwarmRuntime({ live: port, shell: new ShellDouble(), schedule: noRetry, clock: () => NOW });
    expect(runtime.source.currentProjectId).toBe("p1");
    expect(port.sent).toHaveLength(1);
    expect(port.sent[0]?.method).toBe(SINCE);
    expect(port.sent[0]?.params).toMatchObject({ projectId: "p1", afterSeq: 0 });
    expect(runtime.store.getState().ui.projectId).toBe("p1");
    port.reply(SINCE, emptyPage("p1"));
    runtime.dispose();
  });

  it("falls back to the snapshot project when the live port has none, and keeps its title", () => {
    const port = new LivePortDouble(null);
    const shell = new ShellDouble();
    shell.projectInfo = { projectId: "p2", title: "Reef run" };
    const runtime = createSwarmRuntime({ live: port, shell, schedule: noRetry, clock: () => NOW });
    expect(runtime.source.currentProjectId).toBe("p2");
    expect(runtime.store.getState().ui.projectTitle).toBe("Reef run");
    port.reply(SINCE, emptyPage("p2"));
    runtime.dispose();
  });

  it("with no project anywhere there is no stream and the panel reads paused", () => {
    const port = new LivePortDouble(null);
    const runtime = createSwarmRuntime({ live: port, shell: new ShellDouble(), schedule: noRetry, clock: () => NOW });
    expect(runtime.source.currentProjectId).toBeNull();
    expect(port.sent).toHaveLength(0);
    expect(runtime.store.getState().ui.connection).toBe("paused");
    runtime.dispose();
  });

  it("switching the foreground project resets the store and asks the new project for its first page", () => {
    const port = new LivePortDouble("p1");
    const shell = new ShellDouble();
    const runtime = createSwarmRuntime({ live: port, shell, schedule: noRetry, clock: () => NOW });
    // p1's first page is still in flight (no reply yet) when the foreground project changes.
    port.projectId = "p2";
    shell.change({ projectId: "p2", title: "Other run" });

    expect(runtime.source.currentProjectId).toBe("p2");
    expect(runtime.store.getState().ui.projectId).toBe("p2");
    expect(port.sent.at(-1)?.params.projectId).toBe("p2");
    expect(port.sent).toHaveLength(2);
    port.reply(SINCE, emptyPage("p2"));
    runtime.dispose();
  });

  it("dispose stops the stream and leaves the shell", () => {
    const port = new LivePortDouble("p1");
    const shell = new ShellDouble();
    const runtime = createSwarmRuntime({ live: port, shell, schedule: noRetry, clock: () => NOW });
    expect(shell.subscriberCount()).toBe(1);
    port.reply(SINCE, emptyPage("p1"));
    runtime.dispose();
    expect(shell.subscriberCount()).toBe(0);
    expect(runtime.source.currentProjectId).toBeNull();
  });
});

describe("swarmRuntime: a placeholder project id never starts a stream", () => {
  it("a pinned placeholder m1 with no snapshot project starts no stream and does not subscribe", () => {
    const port = new LivePortDouble("m1");
    const runtime = createSwarmRuntime({ live: port, shell: new ShellDouble(), schedule: noRetry, clock: () => NOW });
    expect(runtime.source.currentProjectId).toBeNull();
    expect(port.sent).toHaveLength(0);
    expect(port.subscriptions).toBe(0);
    expect(runtime.store.getState().ui.connection).toBe("paused");
    runtime.dispose();
  });

  it("a pinned placeholder m1 yields to the real snapshot project p3 and never requests m1", () => {
    const port = new LivePortDouble("m1");
    const shell = new ShellDouble();
    shell.projectInfo = { projectId: "p3", title: "Real run" };
    const runtime = createSwarmRuntime({ live: port, shell, schedule: noRetry, clock: () => NOW });
    expect(runtime.source.currentProjectId).toBe("p3");
    expect(port.subscriptions).toBe(1);
    expect(port.sent.length).toBeGreaterThan(0);
    expect(port.sent.every((request) => request.params.projectId === "p3")).toBe(true);
    port.reply(SINCE, emptyPage("p3"));
    runtime.dispose();
  });

  it("a snapshot that names the placeholder m1 starts no stream when the live port has no project", () => {
    const port = new LivePortDouble(null);
    const shell = new ShellDouble();
    shell.projectInfo = { projectId: "m1", title: "Shell fallback" };
    const runtime = createSwarmRuntime({ live: port, shell, schedule: noRetry, clock: () => NOW });
    expect(runtime.source.currentProjectId).toBeNull();
    expect(port.sent).toHaveLength(0);
    expect(port.subscriptions).toBe(0);
    runtime.dispose();
  });
});

describe("swarmRuntime: constants the shell and the panel share", () => {
  it("the placeholder slot name and the one-second mood tick", () => {
    expect(SWARM_SLOT).toBe("swarm-panel");
    expect(SWARM_TICK_MS).toBe(1_000);
  });
});

/** A page with budget events for the given seqs, as the daemon's swarm.events.since returns them. */
function pageOf(projectId: string, seqs: readonly number[], latestSeq: number): Record<string, unknown> {
  return {
    projectId,
    events: seqs.map((seq) => ({
      seq,
      projectId,
      event: { t: "budget.updated", at: NOW + seq, usedUsd: seq, limitUsd: 0, tokens: seq },
    })),
    skipped: [],
    nextAfterSeq: seqs.at(-1) ?? 0,
    latestSeq,
    hasMore: false,
  };
}

/** The source applies a page after its request resolves: one macrotask lets that settle. */
async function settleRuntime(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

describe("swarmRuntime: a daemon restart catches up from the store's cursor", () => {
  it("a new stream epoch for the same project asks for the rows after the cursor, and a re-sent seq is not applied twice", async () => {
    const port = new LivePortDouble("p1");
    const shell = new ShellDouble();
    shell.streamEpoch = "epoch-1";
    const runtime = createSwarmRuntime({ live: port, shell, schedule: noRetry, clock: () => NOW });
    port.reply(SINCE, pageOf("p1", [1, 2], 2));
    await settleRuntime();
    expect(runtime.store.getState().model.lastSeq).toBe(2);
    const sentBefore = port.sent.length;

    // The daemon restarts under a new epoch. The runtime resyncs: one request, from the cursor (seq 2).
    shell.restart("epoch-2");
    expect(port.sent).toHaveLength(sentBefore + 1);
    expect(port.sent.at(-1)?.params.afterSeq).toBe(2);

    // The page overlaps the cursor: seq 2 is re-sent, seq 3 is new. The reducer keeps one of each.
    port.reply(SINCE, pageOf("p1", [2, 3], 3));
    await settleRuntime();
    const model = runtime.store.getState().model;
    expect(model.lastSeq).toBe(3);
    expect(model.appliedCount).toBe(3);
    runtime.dispose();
  });

  it("the same stream epoch does not resync", async () => {
    const port = new LivePortDouble("p1");
    const shell = new ShellDouble();
    shell.streamEpoch = "epoch-1";
    const runtime = createSwarmRuntime({ live: port, shell, schedule: noRetry, clock: () => NOW });
    port.reply(SINCE, pageOf("p1", [1], 1));
    await settleRuntime();
    const sentBefore = port.sent.length;
    shell.restart("epoch-1");
    expect(port.sent).toHaveLength(sentBefore);
    runtime.dispose();
  });

  it("the first epoch the runtime reads is not a restart", async () => {
    const port = new LivePortDouble("p1");
    const shell = new ShellDouble();
    const runtime = createSwarmRuntime({ live: port, shell, schedule: noRetry, clock: () => NOW });
    port.reply(SINCE, pageOf("p1", [1], 1));
    await settleRuntime();
    const sentBefore = port.sent.length;
    shell.restart("epoch-1");
    expect(port.sent).toHaveLength(sentBefore);
    runtime.dispose();
  });
});
