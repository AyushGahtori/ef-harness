import { describe, expect, it } from "vitest";
import {
  REEF_DESKTOP_ONLY_TEXT,
  REEF_NO_PROJECT_TEXT,
  registerCommands,
  type CommandHost,
  type CommandInvocation,
} from "../src/server/commands.js";
import { PANELS, type PanelId } from "../src/rpc.js";
import { PANEL_TITLES } from "../src/gui/view-model.js";
import type { TurnOutcome } from "../src/server/turn.js";

/**
 * `/reef` (Wave 4, P2.4): the Reef panel of the folder's build. Registered through the real `registerCommands` into a
 * named editor double, then executed against a named host double that records what it was asked. Focusing an open panel
 * is the window's job (panel-open.test.ts); here the command must simply ask for the panel again.
 */

interface RecordedCommand {
  readonly name: string;
  readonly description?: string;
  readonly execute: (input: CommandInvocation) => Promise<void>;
}

function FakeCommandEditor(): { editor: { add(definition: RecordedCommand): void }; commands: Map<string, RecordedCommand> } {
  const commands = new Map<string, RecordedCommand>();
  return { editor: { add: (definition) => void commands.set(definition.name, definition) }, commands };
}

interface HostOptions {
  /** Whether the folder has a project known to the plugin. Omit to leave `hasProject` out of the host. */
  readonly hasProject?: boolean;
  /** When set, `ensureProject` rejects with this error (the daemon is down). */
  readonly ensureError?: Error;
  /** Omit to model the TUI, where no desktop window exists to open a panel. */
  readonly withOpenPanel?: boolean;
  /** When set, `openPanel` rejects with this error. */
  readonly openError?: Error;
}

function FakeCommandHost(options: HostOptions = {}): {
  host: CommandHost;
  opened: PanelId[];
  spoken: Array<{ sessionID: string; outcome: TurnOutcome }>;
  logged: string[];
} {
  const opened: PanelId[] = [];
  const spoken: Array<{ sessionID: string; outcome: TurnOutcome }> = [];
  const logged: string[] = [];
  const base = {
    client: {} as never,
    turns: {} as never,
    log: (event: string) => {
      logged.push(event);
    },
    discovery: {} as never,
    xray: {} as never,
    undo: {} as never,
    fixMyself: {} as never,
    ship: {} as never,
    directory: "C:/projects/kitchen-app",
    ensureProject: async () => {
      if (options.ensureError !== undefined) throw options.ensureError;
    },
    speak: async (sessionID: string, outcome: TurnOutcome) => {
      spoken.push({ sessionID, outcome });
    },
  };
  const withPanel = options.withOpenPanel === false ? {} : {
    openPanel: async (panel: PanelId) => {
      if (options.openError !== undefined) throw options.openError;
      opened.push(panel);
    },
  };
  const withKnown = options.hasProject === undefined ? {} : { hasProject: () => options.hasProject === true };
  const host = { ...base, ...withPanel, ...withKnown } as unknown as CommandHost;
  return { host, opened, spoken, logged };
}

function reefCommand(host: CommandHost): RecordedCommand {
  const { editor, commands } = FakeCommandEditor();
  registerCommands(editor, host);
  const command = commands.get("reef");
  if (command === undefined) throw new Error("/reef is not registered");
  return command;
}

describe("/reef: the panel and its titles", () => {
  it("is registered with a description that names the Reef and the Swarm panel", () => {
    const { editor, commands } = FakeCommandEditor();
    registerCommands(editor, FakeCommandHost({ hasProject: true }).host);
    expect(commands.get("reef")?.description).toBe("Open the Reef: the build's live stage and the Swarm panel");
  });

  it("the swarm panel is one of the panels the window can open, titled Reef", () => {
    expect(PANELS).toContain("swarm");
    expect(PANEL_TITLES.swarm).toBe("Reef");
    expect(Object.keys(PANEL_TITLES).sort()).toEqual([...PANELS].sort());
  });
});

describe("/reef: opens the Reef for the folder's project", () => {
  it("asks the window for the swarm panel and tells the person it is open", async () => {
    const { host, opened, spoken } = FakeCommandHost({ hasProject: true });
    await reefCommand(host).execute({ sessionID: "s1" });
    expect(opened).toEqual(["swarm"]);
    expect(spoken).toEqual([{ sessionID: "s1", outcome: { text: "Opened the Reef in the side panel." } }]);
  });

  it("asking again calls the window again: it focuses the open panel rather than adding a second one", async () => {
    const { host, opened } = FakeCommandHost({ hasProject: true });
    const command = reefCommand(host);
    await command.execute({ sessionID: "s1" });
    await command.execute({ sessionID: "s1" });
    expect(opened).toEqual(["swarm", "swarm"]);
  });

  it("with the daemon down, the panel still opens and says it is reconnecting, not an error", async () => {
    const { host, opened, spoken, logged } = FakeCommandHost({ hasProject: true, ensureError: new Error("connect ECONNREFUSED") });
    await reefCommand(host).execute({ sessionID: "s1" });
    expect(opened).toEqual(["swarm"]);
    const text = spoken[0]?.outcome.text ?? "";
    expect(text).toContain("reconnecting");
    expect(text).not.toContain("did not work");
    expect(logged).toContain("command.reef_daemon_down");
  });
});

describe("/reef: no project and no desktop window", () => {
  it("with no project in this folder, says so inline and does not open a panel", async () => {
    const { host, opened, spoken } = FakeCommandHost({ hasProject: false });
    await reefCommand(host).execute({ sessionID: "s1" });
    expect(opened).toEqual([]);
    expect(spoken).toEqual([{ sessionID: "s1", outcome: { text: REEF_NO_PROJECT_TEXT } }]);
  });

  it("without hasProject, a project counts as known only when ensureProject succeeds", async () => {
    const known = FakeCommandHost({});
    await reefCommand(known.host).execute({ sessionID: "s1" });
    expect(known.opened).toEqual(["swarm"]);

    const unknown = FakeCommandHost({ ensureError: new Error("no project") });
    await reefCommand(unknown.host).execute({ sessionID: "s1" });
    expect(unknown.opened).toEqual([]);
    expect(unknown.spoken[0]?.outcome.text).toBe(REEF_NO_PROJECT_TEXT);
  });

  it("in a plain TUI setup with a project, says the Reef opens in the desktop app", async () => {
    const { host, opened, spoken } = FakeCommandHost({ hasProject: true, withOpenPanel: false });
    await reefCommand(host).execute({ sessionID: "s1" });
    expect(opened).toEqual([]);
    expect(spoken[0]?.outcome.text).toBe(REEF_DESKTOP_ONLY_TEXT);
  });

  it("when the window refuses the panel, says /reef did not work and logs the failure", async () => {
    const { host, spoken, logged } = FakeCommandHost({ hasProject: true, openError: new Error("window closed") });
    await reefCommand(host).execute({ sessionID: "s1" });
    expect(spoken[0]?.outcome.text).toBe("/reef did not work: window closed");
    expect(logged).toContain("command.failed");
  });
});
