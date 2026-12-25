/**
 * The end of a build, in the chat: the build's own words and what to do next, never the words for planning. And a turn
 * the host runs again after a restart, on a line EF posted itself, asks no model.
 */
import { describe, expect, it } from "vitest";
import { buildEndText } from "../src/server/build-end.js";
import { HarnessdBrainModel, latestInput, noteOwnLine } from "../src/server/brain-model.js";
import { LiveProgress } from "../src/server/live-progress.js";
import { headerPhase } from "../src/server/rpc-handlers.js";

const ev = (type: string, payload: Record<string, unknown>, seq = 1) => ({ seq, type, payload });
const user = (...texts: string[]) => ({ role: "user", content: texts.map((text) => ({ type: "text", text })) });

describe("a build that ends in the live view", () => {
  it("does not call a failed coding stage planning, and waits for the build's own reason", () => {
    for (const status of ["failed", "stopped"]) {
      const live = new LiveProgress();
      const lines = live.ingest(ev("pipeline.stage", { stage: "coding", status }));
      expect(lines.join(" ")).not.toContain("Planning stopped");
      expect(live.result).toBeNull();
    }
  });

  it("ends with the build's words, so the turn does not stay working", () => {
    for (const type of ["build.completed", "build.failed"]) {
      const live = new LiveProgress();
      live.ingest(ev(type, { status: "paused", message: "Build paused: Deepseek has reached its usage limit. Resume the build when the limit resets." }));
      expect(live.result?.kind).toBe("built");
      expect((live.result as { text: string }).text).toContain("usage limit");
    }
  });
});

describe("what to do next", () => {
  const cases: readonly [string, Record<string, unknown>, string][] = [
    ["stopped by the person", { status: "stopped", message: "Build stopped cleanly." }, "/resume"],
    ["paused at the spending cap", { status: "paused", message: "Build paused: spending cap reached ($10.00 of $10.00 used). Raise the cap, then resume." }, "/resume"],
    ["paused for packages", { status: "paused", message: "Build paused: the app's packages could not be installed." }, "/resume"],
    ["failed before the end", { status: "failed", message: "Build failed final audit (1 unwaived critical/high finding(s))." }, "/build"],
    ["crashed", { message: "The build stopped while coding. Reason: The disk is full. You can start it again." }, "/build"],
  ];
  for (const [name, payload, command] of cases) {
    it(`names the command for a build ${name}`, () => {
      const text = buildEndText(payload);
      expect(text).toContain(String(payload.message));
      expect(text).toContain(command);
      expect(text).not.toContain("Planning");
    });
  }

  it("adds nothing to words that already name a command", () => {
    const message = "Build paused: the finished app could not be checked. Say /build to run the check again.";
    expect(buildEndText({ status: "paused", message })).toBe(message);
  });
});

describe("the header after a build that did not finish", () => {
  it("says the build stopped, and planning only when planning did", () => {
    expect(headerPhase("stopped", false, true)).toBe("build_stopped");
    expect(headerPhase("stopped", false, false)).toBe("planning_stopped");
    expect(headerPhase("stopped", true, true)).toBe("planning_stopped");
  });
});

describe("a turn run again after a restart", () => {
  it("reads a line EF posted itself as no message, and knows it by the message's metadata", () => {
    const own = new Set<string>();
    // The host hands the metadata to its context hook only; the model's prompt has the words alone.
    noteOwnLine(own, "s1", [user("hello"), { ...user("[EF] reply"), metadata: { ef: true } }]);
    expect(latestInput([user("hello"), user("[EF] reply")], own.has("s1"))).toEqual({ kind: "empty" });

    noteOwnLine(own, "s1", [{ ...user("[EF] Build stopped"), metadata: { ef: true } }, user("[EF] Build stopped: task 3 failed.\nWhat does this mean?")]);
    expect(latestInput([user("[EF] Build stopped: task 3 failed.\nWhat does this mean?")], own.has("s1"))).toMatchObject({ kind: "text" });
  });

  it("asks the backend nothing and says nothing", async () => {
    const calls: string[] = [];
    const client = { on: () => undefined, off: () => undefined, call: async (method: string) => void calls.push(method) };
    const turns = {
      scripted: new Map(),
      ownLast: new Set(["unknown-session"]),
      streamOpened: () => undefined,
      streamClosed: () => undefined,
      userText: async () => {
        calls.push("userText");
        return { text: "an answer nobody asked for" };
      },
    };
    const brain = new HarnessdBrainModel("ef", client as never, turns as never, () => undefined);
    const { stream } = await brain.doStream({ prompt: [user("[EF] reply")] } as never);
    const parts: { type: string }[] = [];
    for await (const part of stream as unknown as AsyncIterable<{ type: string }>) parts.push(part);
    expect(calls).toEqual([]);
    expect(parts.map((part) => part.type)).toEqual(["stream-start", "finish"]);
  });
});
