import { describe, expect, it, vi } from "vitest";
import { ChatTargetStore } from "../src/chat-target.js";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import type { HarnessdClient, HarnessdEvent } from "../src/server/harnessd/client.js";
import { PlanningFollower } from "../src/server/planning-follow.js";
import { ProjectMap } from "../src/server/project-map.js";
import { EfTurns, NOT_NOW_LABEL, RETRY_LABEL, type Storage, type TurnOutcome } from "../src/server/turn.js";

// B3.1: a failed planning run ends with a retry card. "Retry from where it stopped" runs the /retry RPC once; "Not now" runs nothing.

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

type Listener = (event: HarnessdEvent) => void;

/** A fake harnessd client that records calls and keeps its event listeners, so a test can emit events. */
function fakeClient(answer: (method: string, params: Record<string, unknown>) => unknown = () => ({})) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const listeners = new Set<Listener>();
  const client = {
    connected: true,
    sequence: 1,
    projectScope: null,
    call: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "projects.summary") {
        return { projects: [{ projectId: "proj-1", workspaceDir: "/repo", title: "Repo", phase: "building" }] };
      }
      return answer(method, params);
    }),
    on: vi.fn((_event: string, listener: Listener) => {
      listeners.add(listener);
    }),
    off: vi.fn((_event: string, listener: Listener) => {
      listeners.delete(listener);
    }),
    registerHost: vi.fn(),
    emit: (event: HarnessdEvent) => {
      for (const listener of [...listeners]) listener(event);
    },
  };
  return { client: client as unknown as HarnessdClient, raw: client, calls };
}

function turnsWith(client: HarnessdClient) {
  const projects = new ProjectMap(client, "/repo", noopLog);
  return new EfTurns(client, projects, memoryStorage(), noopLog);
}

const planRetryCalls = (calls: Array<{ method: string; params?: Record<string, unknown> }>) => calls.filter((call) => call.method === "plan.retry");

describe("the retry card", () => {
  it("is a question card with Retry and Not now, and its answer is stored under the card's id", async () => {
    const { client } = fakeClient();
    const turns = turnsWith(client);

    const offered = await turns.retryOffer("Planning stopped at architecture: The model timed out.");

    expect(offered.text).toBe("Planning stopped at architecture: The model timed out.");
    expect(offered.question).toBeDefined();
    const options = offered.question?.input.questions[0]?.options.map((option) => option.label);
    expect(options).toEqual([RETRY_LABEL, "Try another model", NOT_NOW_LABEL]);
  });

  it("picking Retry calls plan.retry once, and a repeated answer to the same card calls it no more", async () => {
    const fake = fakeClient((method) => (method === "plan.retry" ? { triggered: true } : {}));
    const turns = turnsWith(fake.client);
    const offered = await turns.retryOffer("Planning stopped: boom");
    const toolCallId = offered.question?.toolCallId ?? "";

    const first = await turns.answers("ses-1", toolCallId, RETRY_LABEL);
    await turns.answers("ses-1", toolCallId, RETRY_LABEL);

    expect(planRetryCalls(fake.calls)).toHaveLength(1);
    expect(planRetryCalls(fake.calls)[0]?.params).toEqual({ wait: false });
    expect(first.text).toContain("/retry works too.");
  });

  it("picking Not now does nothing: no plan.retry call, and the text says /retry is still there", async () => {
    const fake = fakeClient();
    const turns = turnsWith(fake.client);
    const offered = await turns.retryOffer("Planning stopped: boom");

    const reply = await turns.answers("ses-1", offered.question?.toolCallId ?? "", NOT_NOW_LABEL);

    expect(planRetryCalls(fake.calls)).toHaveLength(0);
    expect(reply.text).toContain("/retry");
  });

  it("typing plain 'retry' or 'continue' into the retry card runs plan.retry", async () => {
    const fake = fakeClient((method) => (method === "plan.retry" ? { triggered: true } : {}));
    const turns = turnsWith(fake.client);
    const offered = await turns.retryOffer("Planning stopped: boom");
    const wrapped = 'User has answered your questions: "Run planning again from where it stopped?"="retry"';

    const reply = await turns.answers("ses-1", offered.question?.toolCallId ?? "", wrapped);

    expect(planRetryCalls(fake.calls)).toHaveLength(1);
    expect(reply.text).toContain("restarted");
  });

  it("typing a question into the retry card sends it to chat and keeps a fresh retry card open while stopped", async () => {
    const fake = fakeClient((method) =>
      method === "chat.send"
        ? { accepted: true, reply: "What happened: architecture hit a blocker.", phase: "stopped", planningStopped: true }
        : {},
    );
    const turns = turnsWith(fake.client);
    const offered = await turns.retryOffer("Planning stopped: boom");
    const wrapped = 'User has answered your questions: "Run planning again from where it stopped?"="what happened?"';

    const reply = await turns.answers("ses-1", offered.question?.toolCallId ?? "", wrapped);

    expect(fake.calls.some((call) => call.method === "chat.send" && call.params.text === "what happened?")).toBe(true);
    expect(reply.text).toContain("What happened");
    expect(reply.question).toBeDefined();
    expect(reply.question?.input.questions[0]?.options.map((o) => o.label)).toEqual([RETRY_LABEL, "Try another model", NOT_NOW_LABEL]);
  });

  it("typing a change-and-retry instruction into the retry card forwards it to chat without re-showing a stopped card once restarted", async () => {
    const fake = fakeClient((method) =>
      method === "chat.send"
        ? { accepted: true, restarted: true, reply: "Got it — noted your change and restarted planning." }
        : {},
    );
    const turns = turnsWith(fake.client);
    const offered = await turns.retryOffer("Planning stopped: boom");
    const wrapped =
      'User has answered your questions: "Run planning again from where it stopped?"="continue, but change this feature"';

    const reply = await turns.answers("ses-1", offered.question?.toolCallId ?? "", wrapped);

    expect(
      fake.calls.some((call) => call.method === "chat.send" && call.params.text === "continue, but change this feature"),
    ).toBe(true);
    expect(reply.text).toContain("restarted planning");
    expect(reply.question).toBeUndefined();
  });

  it("re-offers the retry card if plan.retry fails so the user can retry again", async () => {
    const fake = fakeClient((method) => {
      if (method === "plan.retry") throw new Error("backend busy");
      return {};
    });
    const turns = turnsWith(fake.client);
    const offered = await turns.retryOffer("Planning stopped: boom");

    const reply = await turns.answers("ses-1", offered.question?.toolCallId ?? "", RETRY_LABEL);

    expect(reply.text).toContain("backend busy");
    expect(reply.question).toBeDefined();
  });
});

describe("a failed planning follow", () => {
  it("closes with the retry card, and its text says how to retry", async () => {
    const fake = fakeClient();
    const offered: TurnOutcome[] = [];
    const retryOffer = vi.fn(async (failure: string): Promise<TurnOutcome> => {
      const reply = { text: failure, question: { toolCallId: "ef-r-test", input: { questions: [] } } };
      offered.push(reply);
      return reply;
    });
    let scripted: TurnOutcome | undefined;
    const follower = new PlanningFollower({
      client: fake.client,
      sessions: () => ["ses-1"],
      busy: () => false,
      speak: async (_session, outcome) => {
        scripted = outcome;
      },
      accepts: () => true,
      log: noopLog,
      retryOffer,
      idleCloseMs: 60_000,
    });
    follower.start();

    fake.raw.emit({ seq: 1, type: "pipeline.stage", payload: { stage: "architecture", status: "started" } } as HarnessdEvent);
    expect(scripted?.follow).toBeDefined();
    const closing = scripted?.follow?.run(() => undefined);
    fake.raw.emit({
      seq: 2,
      type: "pipeline.failed",
      payload: { stage: "architecture", message: "The model timed out." },
    } as HarnessdEvent);
    const result = await closing;

    expect(retryOffer).toHaveBeenCalledTimes(1);
    expect(result?.text).toContain("Planning stopped at architecture: The model timed out.");
    expect(result?.text).toContain("/retry");
    expect(result?.question?.toolCallId).toBe("ef-r-test");
    expect(offered).toHaveLength(1);
  });
});

describe("a busy chat turn whose planning run failed", () => {
  it("ends with the retry card as a question tool call", async () => {
    const fake = fakeClient((method) => {
      if (method !== "chat.send") return {};
      // The run starts and fails while the chat message is still being handled.
      fake.raw.emit({ seq: 1, type: "pipeline.stage", payload: { stage: "architecture", status: "started" } } as HarnessdEvent);
      fake.raw.emit({ seq: 2, type: "pipeline.failed", payload: { stage: "architecture", message: "The model timed out." } } as HarnessdEvent);
      return { accepted: true, reply: "Planning is running." };
    });
    const turns = turnsWith(fake.client);
    turns.chatTarget = new ChatTargetStore();
    const model = new HarnessdBrainModel("brain", fake.client, turns, noopLog);

    const { stream } = await model.doStream({
      prompt: [{ role: "user", content: [{ type: "text", text: "make it so" }] }],
      headers: { "x-opencode-session-id": "ses-1" },
    });
    const reader = stream.getReader();
    const parts: Array<{ type: string; toolName?: string; toolCallId?: string }> = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value as { type: string; toolName?: string; toolCallId?: string });
    }

    const question = parts.find((part) => part.type === "tool-call" && part.toolName === "question");
    expect(question?.toolCallId?.startsWith("ef-r-")).toBe(true);
    expect(parts.find((part) => part.type === "finish")).toBeDefined();
  });
});
