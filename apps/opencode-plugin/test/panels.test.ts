import { describe, expect, it } from "vitest";
import { registerCommands, type CommandHost, type CommandInvocation } from "../src/server/commands.js";
import { PANELS, type PanelId } from "../src/rpc.js";
import { PANEL_TITLES } from "../src/gui/view-model.js";
import type { TurnOutcome } from "../src/server/turn.js";

/**
 * The panels and the slash commands that open them (MUST 1). Each command is registered through the real
 * `registerCommands` into a named editor double, then executed with a named host double that records what it was asked.
 * The renderer's surface registry (apps/renderer/src/app/surfaces.ts) already maps the xray and combination tabs; this test
 * checks the plugin side of that contract.
 */

interface RecordedCommand {
  readonly name: string;
  readonly execute: (input: CommandInvocation) => Promise<void>;
}

function FakeCommandEditor(): { editor: { add(definition: RecordedCommand): void }; commands: Map<string, RecordedCommand> } {
  const commands = new Map<string, RecordedCommand>();
  return { editor: { add: (definition) => void commands.set(definition.name, definition) }, commands };
}

function FakeCommandHost(): {
  host: CommandHost;
  opened: PanelId[];
  spoken: Array<{ sessionID: string; outcome: TurnOutcome }>;
  xrayCalls: string[];
  undoCalls: string[];
} {
  const opened: PanelId[] = [];
  const spoken: Array<{ sessionID: string; outcome: TurnOutcome }> = [];
  const xrayCalls: string[] = [];
  const undoCalls: string[] = [];
  const host = {
    client: {} as never,
    turns: {} as never,
    log: () => undefined,
    discovery: {} as never,
    xray: {
      show: async (sessionID: string) => {
        xrayCalls.push(sessionID);
        return "Opened X-Ray in the side panel.";
      },
    } as never,
    undo: {
      start: async (sessionID: string) => {
        undoCalls.push(sessionID);
        return "Pick the feature to undo below.";
      },
    } as never,
    directory: "C:/projects/kitchen-app",
    ensureProject: async () => undefined,
    speak: async (sessionID: string, outcome: TurnOutcome) => {
      spoken.push({ sessionID, outcome });
    },
    openPanel: async (panel: PanelId) => {
      opened.push(panel);
    },
  } as unknown as CommandHost;
  return { host, opened, spoken, xrayCalls, undoCalls };
}

describe("panels (MUST 1)", () => {
  it("PANELS includes xray and combination, and every panel has a title", () => {
    expect(PANELS).toContain("xray");
    expect(PANELS).toContain("combination");
    expect(Object.keys(PANEL_TITLES).sort()).toEqual([...PANELS].sort());
    expect(PANEL_TITLES.xray).toBe("X-Ray");
    expect(PANEL_TITLES.combination).toBe("Combination");
  });
});

describe("the commands that open them", () => {
  it("/xray runs the X-Ray flow for this folder, and /combination asks the window to open the Combination panel", async () => {
    const { editor, commands } = FakeCommandEditor();
    const { host, opened, spoken, xrayCalls } = FakeCommandHost();
    registerCommands(editor, host);
    expect(commands.has("xray")).toBe(true);
    expect(commands.has("combination")).toBe(true);

    await commands.get("xray")!.execute({ sessionID: "s1", prompt: "" });
    expect(xrayCalls).toEqual(["s1"]);
    expect(spoken.at(-1)?.outcome.text).toBe("Opened X-Ray in the side panel.");

    await commands.get("combination")!.execute({ sessionID: "s1", prompt: "" });
    expect(opened).toEqual(["combination"]);
    expect(spoken.at(-1)?.outcome.text).toBe("Opened Combination in the side panel.");
  });

  it("/undo starts the undo flow in the session", async () => {
    const { editor, commands } = FakeCommandEditor();
    const { host, undoCalls, spoken } = FakeCommandHost();
    registerCommands(editor, host);
    await commands.get("undo")!.execute({ sessionID: "s2", prompt: "" });
    expect(undoCalls).toEqual(["s2"]);
    expect(spoken.at(-1)?.outcome.text).toBe("Pick the feature to undo below.");
  });

  it("/stage with an unknown word says the three stages and sets nothing", async () => {
    const { editor, commands } = FakeCommandEditor();
    const { host, spoken } = FakeCommandHost();
    registerCommands(editor, host);
    expect(commands.has("stage")).toBe(true);
    await commands.get("stage")!.execute({ sessionID: "s1", prompt: "beta" });
    expect(spoken.at(-1)?.outcome.text).toBe('Unknown stage "beta". Say /stage prototype, mvp, production to set the project stage.');
  });

  it("keeps the existing commands registered", async () => {
    const { editor, commands } = FakeCommandEditor();
    registerCommands(editor, FakeCommandHost().host);
    for (const name of ["accept", "autopilot", "defer", "plan", "build", "pause", "stop", "resume", "status", "promote", "office", "board", "canvas", "projects"]) {
      expect(commands.has(name), name).toBe(true);
    }
  });
});
