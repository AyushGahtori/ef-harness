import { describe, expect, it, vi } from "vitest";
import { ChatTargetStore, type SelectTarget } from "../src/chat-target.js";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import { EfTurns, type Storage } from "../src/server/turn.js";

const noopLog = () => undefined;

function memoryStorage(): Storage {
  const map = new Map<string, unknown>();
  return {
    get: async (key) => map.get(key),
    set: async (key, value) => {
      map.set(key, value);
    },
  };
}

interface Recorded {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

/** A fake harnessd: `chat.send` answers from `answer`, which may wait (to model a message in flight). */
function fakeHarnessd(answer: (params: Record<string, unknown>) => Promise<unknown> | unknown = () => ({ reply: "ok", turnId: "t-1" })) {
  const calls: Recorded[] = [];
  const client = {
    connected: true,
    sequence: 1,
    projectScope: null,
    call: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "projects.summary") {
        return { projects: [{ projectId: "proj-1", workspaceDir: "/repo", title: "Repo", phase: "discovering" }] };
      }
      if (method === "chat.send") return answer(params);
      return {};
    }),
    on: vi.fn(),
    off: vi.fn(),
    registerHost: vi.fn(),
  } as unknown as HarnessdClient;
  return { client, calls, chatSends: () => calls.filter((call) => call.method === "chat.send") };
}

function setup(answer?: Parameters<typeof fakeHarnessd>[0]) {
  const fake = fakeHarnessd(answer);
  const projects = new ProjectMap(fake.client, "/repo", noopLog);
  const turns = new EfTurns(fake.client, projects, memoryStorage(), noopLog);
  const store = new ChatTargetStore();
  turns.chatTarget = store;
  const model = new HarnessdBrainModel("brain", fake.client, turns, noopLog);
  return { ...fake, turns, store, model };
}

/** One user message through the brain model, the way OpenCode sends it, drained to its end. */
async function say(model: HarnessdBrainModel, text: string, sessionID = "ses-1"): Promise<void> {
  const { stream } = await model.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text }] }],
    headers: { "x-opencode-session-id": sessionID },
  });
  const reader = stream.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) return;
  }
}

const node = (id: string, label: string): SelectTarget => ({ kind: "canvas_node", id, label });
const element = (selector: string, label: string): SelectTarget => ({ kind: "preview_element", id: selector, label, selector, route: "/login" });

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("the held target rides in the real chat.send payload", () => {
  it("a user message sends the Canvas node it is about as selectTarget, with the text unchanged", async () => {
    const { chatSends, store, model } = setup();
    store.point(node("n-7", "Postgres service"));
    await say(model, "make this use Postgres");
    const [send] = chatSends();
    expect(send?.params.text).toBe("make this use Postgres");
    expect(send?.params.selectTarget).toEqual(node("n-7", "Postgres service"));
  });

  it("the newest selection replaces the old one on the next message", async () => {
    const { chatSends, store, model } = setup();
    store.point(node("n-1", "Cache"));
    await say(model, "first");
    store.point(element("div > a", "Docs"));
    await say(model, "second");
    expect(chatSends().map((call) => call.params.selectTarget)).toEqual([node("n-1", "Cache"), element("div > a", "Docs")]);
  });

  it("a cleared target is not sent at all", async () => {
    const { chatSends, store, model } = setup();
    store.point(node("n-1", "Cache"));
    store.clear();
    await say(model, "no target now");
    expect(chatSends()[0]?.params).not.toHaveProperty("selectTarget");
  });

  it("a project switch (the window clears the target) leaves the next message without one", async () => {
    const { chatSends, store, model } = setup();
    store.point(node("n-1", "Cache"));
    store.clear();
    await say(model, "in the other project");
    expect(chatSends()[0]?.params).not.toHaveProperty("selectTarget");
  });

  it("starter and command messages never carry the target: only the person's own text does", async () => {
    const { chatSends, store, turns } = setup();
    store.point(node("n-1", "Cache"));
    await turns.userText("ses-1", "Tell me about the product.", "starter-1");
    expect(chatSends()[0]?.params).not.toHaveProperty("selectTarget");
  });

  it("a selection made while a message is in flight is for the next message; the in-flight one keeps its target", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { chatSends, store, model } = setup(async () => {
      await gate;
      return { reply: "ok", turnId: "t-1" };
    });
    store.point(node("n-1", "Cache"));
    const first = say(model, "in flight");
    for (let tries = 0; chatSends().length === 0 && tries < 50; tries += 1) await settle();
    expect(chatSends()).toHaveLength(1);
    store.point(element("div > a", "Docs"));
    release();
    await first;
    await say(model, "next");
    expect(chatSends().map((call) => call.params.selectTarget)).toEqual([node("n-1", "Cache"), element("div > a", "Docs")]);
  });

  it("a message the steering gate holds keeps its target for Apply", async () => {
    const { store, turns, model, chatSends } = setup();
    turns.steeringGate = async () => ({ text: "Change held for a card." });
    store.point(node("n-3", "Auth"));
    await say(model, "change the login");
    expect(chatSends()).toHaveLength(0);
    expect(turns.takeHeldTarget("ses-1")).toEqual(node("n-3", "Auth"));
    expect(turns.takeHeldTarget("ses-1")).toBeNull();
  });
});
