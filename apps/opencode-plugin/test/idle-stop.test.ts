// covers: AREA-PLUGIN — /pause and /stop do not say a build was paused or stopped when none was running
import { describe, expect, it } from "vitest";
import { registerCommands, type CommandHost, type CommandInvocation } from "../src/server/commands.js";

const say = (name: string, wasRunning: boolean): Promise<string> => answer(name, { wasRunning });

async function answer(name: string, reply: Record<string, unknown>): Promise<string> {
  const commands = new Map<string, { execute: (input: CommandInvocation) => Promise<void> }>();
  const spoken: string[] = [];
  const host = {
    client: { call: async () => reply },
    ensureProject: async () => undefined,
    speak: async (_session: string, outcome: { text: string }) => spoken.push(outcome.text),
    log: () => undefined,
  } as unknown as CommandHost;
  registerCommands({ add: (definition) => commands.set(definition.name, definition) } as never, host);
  await commands.get(name)!.execute({ sessionID: "s1", prompt: "" } as never);
  return spoken.join("\n");
}

describe("pause and stop with nothing running", () => {
  it("say there is nothing to do", async () => {
    expect(await say("stop", false)).toBe("No build is running, so there is nothing to stop.");
    expect(await say("pause", false)).toBe("No build is running, so there is nothing to pause.");
    expect(await say("stop", true)).toBe("Build stopped.");
  });
});

describe("resume and land with nothing to do", () => {
  it("say so", async () => {
    expect(await answer("resume", { resumedBuildStatus: null })).toBe("There is no paused build to resume.");
    expect(await answer("resume", { resumedBuildStatus: "running" })).toBe("The build is running.");
  });
});
