import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionForms, type FormApi } from "../src/server/action-forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import type { ProjectMap } from "../src/server/project-map.js";
import { CANNOT_CHECK_TEXT, SteeringPreviewFlow } from "../src/server/steering-preview-flow.js";
import { EfTurns, type Storage } from "../src/server/turn.js";
import { repoRoot } from "@ef-harness/test-kit";

/**
 * The chat send path with the steering gate (BUG-031, BUG-032, BUG-033b). Every backend call and the project open are recorded
 * in one trace, so the order is checked too. The answers table is mutable: a test can bring the daemon back between two sends.
 */

const CHANGE = "Change authentication flow to use magic links";
const HELD_NOTHING = { affectedTasks: [], unaffectedTasks: ["task-auth"], control: null };

afterEach(() => {
  vi.useRealTimers();
});

function wire(answers: Record<string, unknown | Error>) {
  const trace: string[] = [];
  const client = {
    call: async (method: string) => {
      trace.push(method);
      const answer = answers[method] ?? {};
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as HarnessdClient;
  const projects = {
    workItemFor: () => undefined,
    ensureOpen: async () => {
      trace.push("ensureOpen");
    },
    invalidate: () => undefined,
  } as unknown as ProjectMap;
  const storage: Storage = { get: async () => undefined, set: async () => undefined };
  const turns = new EfTurns(client, projects, storage, () => undefined);
  const forms = new ActionForms({ create: async () => ({ id: "form-1" }) } satisfies FormApi, () => undefined, async () => undefined);
  const flow = new SteeringPreviewFlow({
    client,
    forms,
    post: async () => undefined,
    apply: (sessionID, text) => turns.userText(sessionID, text, "steer-apply-1", { skipSteeringGate: true }),
    log: () => undefined,
  });
  turns.steeringGate = (sessionID, text) => flow.gate(sessionID, text);
  return { turns, trace, answers };
}

describe("a message sent with no build running", () => {
  it("with the daemon down: the project opens first, the gate does not hold, chat.send fails in readable words, and nothing is cached", async () => {
    const down = new Error("harnessd did not accept a connection");
    const { turns, trace, answers } = wire({ "daemon.status": down, "chat.send": down });
    const first = await turns.userText("s1", "Add a login screen", "op-down");
    expect(trace).toEqual(["ensureOpen", "daemon.status", "chat.send"]);
    expect(first.transient).toBe(true);
    expect(first.text).toContain("Send it again");
    expect(first.text).not.toContain("couldn't check");

    // The daemon is back: OpenCode's retry of the same message (same op id) really reaches chat.send.
    answers["daemon.status"] = { buildRunning: false };
    answers["chat.send"] = { reply: "Got it.", turnId: "t1" };
    const second = await turns.userText("s1", "Add a login screen", "op-down");
    expect(second.text).toBe("Got it.");
    expect(trace.filter((method) => method === "chat.send")).toHaveLength(2);
  });

  it("a status read that hangs past 3 s counts as no build, and the message goes on to chat.send", async () => {
    vi.useFakeTimers();
    const { turns, trace } = wire({ "daemon.status": new Promise(() => undefined), "chat.send": { reply: "Sent.", turnId: "t2" } });
    const pending = turns.userText("s1", CHANGE, "op-hang");
    await vi.advanceTimersByTimeAsync(3_000);
    const outcome = await pending;
    expect(outcome.text).toBe("Sent.");
    expect(trace).toEqual(["ensureOpen", "daemon.status", "chat.send"]);
  });
});

describe("a message sent while a build runs", () => {
  it("a failed preview holds the message: CANNOT_CHECK, transient, and the same op id checks again", async () => {
    const { turns, trace, answers } = wire({ "daemon.status": { buildRunning: true }, "chat.preview": new Error("daemon timed out") });
    const held = await turns.userText("s1", CHANGE, "op-held");
    expect(held.text).toBe(CANNOT_CHECK_TEXT);
    expect(held.transient).toBe(true);

    answers["chat.preview"] = HELD_NOTHING;
    answers["chat.send"] = { reply: "Noted.", turnId: "t3" };
    const retried = await turns.userText("s1", CHANGE, "op-held");
    expect(retried.text).toBe("Noted.");
    expect(trace.filter((method) => method === "chat.preview")).toHaveLength(2);
    expect(trace.filter((method) => method === "chat.send")).toHaveLength(1);
  });

  it("the project is opened before the preview, so the preview names this folder's project", async () => {
    const { turns, trace } = wire({ "daemon.status": { buildRunning: true }, "chat.preview": HELD_NOTHING, "chat.send": { reply: "ok", turnId: "t4" } });
    await turns.userText("s1", CHANGE, "op-order");
    expect(trace.indexOf("ensureOpen")).toBeLessThan(trace.indexOf("chat.preview"));
  });
});
