import { describe, expect, it } from "vitest";
import { EmbedRegistry, embedKey, type EmbedHandle, type EmbedKey } from "../src/gui/embed-registry.js";
import { panelRequestTargetsWindow, type WindowSession } from "../src/gui/panel-open.js";
import { readOpenPanel } from "../src/gui/view-model.js";
import { PANELS } from "../src/rpc.js";
import { registerCommands, type CommandHost, type CommandInvocation } from "../src/server/commands.js";

/**
 * Two windows on one EF project (Wave 4, P2.4). Each window shows its own session; `/reef` typed in one session must
 * focus the Reef of that window, and each window keeps its own Reef embed. The pieces are the real ones: `/reef` through
 * `registerCommands`, the event as the server emits it (the payload the server builds, mirrored here), `readOpenPanel`
 * and the routing check the GUI runs in each window, and the real `EmbedRegistry` that the main part keys by window.
 */

const PROJECT = "proj-kitchen";
const DIR = "C:/projects/kitchen-app";

interface FakeEmbed extends EmbedHandle {
  disposed: boolean;
}

interface Window {
  readonly id: number;
  readonly session: WindowSession;
}

function TwoWindows(): { windows: Window[]; registry: EmbedRegistry<FakeEmbed>; created: number[]; disposed: number[] } {
  const windows: Window[] = [
    { id: 1, session: { sessionID: "S1", directory: DIR } },
    { id: 2, session: { sessionID: "S2", directory: DIR } },
  ];
  const created: number[] = [];
  const disposed: number[] = [];
  const registry = new EmbedRegistry<FakeEmbed>();
  return { windows, registry, created, disposed };
}

/** The Reef embed a window asks the main part for: the key carries the window, the panel and the project. */
function reefKey(windowId: number): EmbedKey {
  return { window: windowId, panel: "swarm", projectId: PROJECT };
}

function openReefEmbed(
  registry: EmbedRegistry<FakeEmbed>,
  created: number[],
  disposed: number[],
  windowId: number,
): FakeEmbed {
  return registry.open(reefKey(windowId), () => {
    created.push(windowId);
    const embed: FakeEmbed = {
      id: `embed-${String(windowId)}`,
      disposed: false,
      dispose() {
        embed.disposed = true;
        disposed.push(windowId);
      },
      setTheme() {},
    };
    return embed;
  });
}

/** Runs `/reef` in `sessionID` and returns the event the server would emit for it. */
async function reefEvent(sessionID: string): Promise<unknown> {
  const commands = new Map<string, { execute: (input: CommandInvocation) => Promise<void> }>();
  const emitted: unknown[] = [];
  const host = {
    log: () => undefined,
    ensureProject: async () => undefined,
    hasProject: () => true,
    speak: async () => undefined,
    // The server's command host emits this event; the payload is built the same way (server/index.ts).
    openPanel: async (panel: string, asking?: string) => {
      emitted.push({ panel, directory: DIR, ...(asking === undefined ? {} : { sessionID: asking }) });
    },
  } as unknown as CommandHost;
  registerCommands(
    {
      add: (definition) => {
        commands.set(definition.name, definition);
      },
    },
    host,
  );
  await commands.get("reef")?.execute({ sessionID });
  const event = emitted[0];
  if (event === undefined) throw new Error("/reef emitted no panel event");
  return event;
}

/** Delivers an event to every window, as the desktop does. Returns the windows that acted on it. */
function deliver(
  event: unknown,
  windows: readonly Window[],
  registry: EmbedRegistry<FakeEmbed>,
  created: number[],
  disposed: number[],
): number[] {
  const request = readOpenPanel(event, PANELS);
  if (!request) throw new Error("the event is not an openPanel request");
  const acted: number[] = [];
  for (const window of windows) {
    if (!panelRequestTargetsWindow({ directory: request.directory, sessionID: request.sessionID }, window.session)) continue;
    acted.push(window.id);
    openReefEmbed(registry, created, disposed, window.id);
  }
  return acted;
}

describe("two windows on one project: each keeps its own Reef", () => {
  it("each window's Reef embed has its own key, so the two never share a page", () => {
    const { registry, created, disposed } = TwoWindows();
    const first = openReefEmbed(registry, created, disposed, 1);
    const second = openReefEmbed(registry, created, disposed, 2);

    expect(embedKey(reefKey(1))).toBe(`1:swarm:${PROJECT}`);
    expect(embedKey(reefKey(2))).toBe(`2:swarm:${PROJECT}`);
    expect(first).not.toBe(second);
    expect(registry.size).toBe(2);
  });

  it("/reef from the session in window 2 focuses window 2's Reef and leaves window 1's alone", async () => {
    const { windows, registry, created, disposed } = TwoWindows();
    const window1 = openReefEmbed(registry, created, disposed, 1);
    const window2 = openReefEmbed(registry, created, disposed, 2);
    created.length = 0;

    const acted = deliver(await reefEvent("S2"), windows, registry, created, disposed);

    expect(acted).toEqual([2]);
    // Focusing the open Reef returns its existing embed: nothing is created, and window 1's page is untouched.
    expect(created).toEqual([]);
    expect(openReefEmbed(registry, created, disposed, 2)).toBe(window2);
    expect(openReefEmbed(registry, created, disposed, 1)).toBe(window1);
    expect(window1.disposed).toBe(false);
  });

  it("/reef from the session in window 1 focuses window 1's Reef, and the other window is not touched", async () => {
    const { windows, registry, created, disposed } = TwoWindows();
    deliver(await reefEvent("S1"), windows, registry, created, disposed);
    expect(created).toEqual([1]);
    expect(registry.forWindow(2)).toEqual([]);
  });

  it("asking again in the same window focuses its Reef rather than adding a second embed", async () => {
    const { windows, registry, created, disposed } = TwoWindows();
    const acted = [
      ...deliver(await reefEvent("S1"), windows, registry, created, disposed),
      ...deliver(await reefEvent("S1"), windows, registry, created, disposed),
    ];
    expect(acted).toEqual([1, 1]);
    expect(created).toEqual([1]);
    expect(registry.size).toBe(1);
  });

  it("closing window 1 releases only window 1's Reef embed", async () => {
    const { windows, registry, created, disposed } = TwoWindows();
    deliver(await reefEvent("S1"), windows, registry, created, disposed);
    deliver(await reefEvent("S2"), windows, registry, created, disposed);

    expect(registry.releaseWindow(1)).toBe(1);
    expect(disposed).toEqual([1]);
    expect(registry.forWindow(2)).toHaveLength(1);
  });
});

describe("two windows on one project: which window a /reef reaches", () => {
  it("a window that shows no session, or another folder, does not open the Reef", async () => {
    const { windows, registry, created, disposed } = TwoWindows();
    const crowded: Window[] = [
      ...windows,
      { id: 3, session: { sessionID: null, directory: DIR } },
      { id: 4, session: { sessionID: "S4", directory: "C:/projects/other" } },
    ];
    const acted = deliver(await reefEvent("S1"), crowded, registry, created, disposed);
    expect(acted).toEqual([1]);
  });

  it("the broadcast /office request still reaches every window showing the folder", () => {
    const { windows, registry, created, disposed } = TwoWindows();
    const acted = deliver({ panel: "office", directory: DIR }, windows, registry, created, disposed);
    expect(acted).toEqual([1, 2]);
  });

  it("the server's event carries the asking session for /reef, and none for the broadcast panels", async () => {
    expect(await reefEvent("S2")).toEqual({ panel: "swarm", directory: DIR, sessionID: "S2" });
    expect(readOpenPanel({ panel: "office", directory: DIR }, PANELS)?.sessionID).toBeNull();
    expect(readOpenPanel({ panel: "swarm", directory: DIR, sessionID: "S2" }, PANELS)?.sessionID).toBe("S2");
  });
});
