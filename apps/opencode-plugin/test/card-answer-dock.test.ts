import { describe, expect, it } from "vitest";
import { ChatTargetStore } from "../src/chat-target.js";
import { HarnessdBrainModel } from "../src/server/brain-model.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import { CONTINUE_LABEL, EfTurns, RETRY_LABEL, type Storage } from "../src/server/turn.js";

// B11: the retry card's answer, from the question dock, runs plan.retry exactly once and never a chat-model turn. Driven
// through HarnessdBrainModel.doStream, the entry the dock's answer reaches.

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

function fake() {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client = {
    connected: true,
    sequence: 1,
    projectScope: null,
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "projects.summary") {
        return { projects: [{ projectId: "proj-1", workspaceDir: "/repo", title: "Repo", phase: "stopped" }] };
      }
      if (method === "plan.retry") return { triggered: true, message: "Planning restarted." };
      if (method === "chat.send") return { accepted: true, reply: "Here is a fake plan." };
      return {};
    },
    on: () => undefined,
    off: () => undefined,
    registerHost: () => undefined,
  } as unknown as HarnessdClient;
  const turns = new EfTurns(client, new ProjectMap(client, "/repo", noopLog), memoryStorage(), noopLog);
  turns.chatTarget = new ChatTargetStore();
  const model = new HarnessdBrainModel("brain", client, turns, noopLog);
  return { turns, model, calls };
}

/** Runs one model call, as the dock's answer does, and returns its parts. */
async function run(model: HarnessdBrainModel, prompt: unknown[]): Promise<Array<{ type: string; toolName?: string }>> {
  const { stream } = await model.doStream({
    prompt: prompt as never,
    headers: { "x-opencode-session-id": "ses-1" },
  } as never);
  const reader = (stream as ReadableStream<unknown>).getReader();
  const parts: Array<{ type: string; toolName?: string }> = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value as { type: string; toolName?: string });
  }
  return parts;
}

/** The dock's answer as the question tool's result: the card's id, and the label the person picked. */
const toolAnswer = (toolCallId: string, label: string) => [
  { role: "user", content: [{ type: "text", text: "make it so" }] },
  { role: "assistant", content: [{ type: "tool-call", toolCallId, toolName: "question", input: {} }] },
  {
    role: "tool",
    content: [{ type: "tool-result", toolCallId, toolName: "question", output: { type: "text", value: label } }],
  },
];

const methods = (calls: Array<{ method: string }>, method: string) => calls.filter((call) => call.method === method);

describe("the retry card's answer runs planning once, with no chat-model turn (B11)", () => {
  it("picking 'Retry from where it stopped' in the dock calls plan.retry once and no chat turn", async () => {
    const f = fake();
    const offered = await f.turns.retryOffer("Planning stopped at feature plans: feature_plans_failed.");
    const toolCallId = offered.question?.toolCallId ?? "";

    await run(f.model, toolAnswer(toolCallId, RETRY_LABEL));

    expect(methods(f.calls, "plan.retry")).toHaveLength(1);
    expect(methods(f.calls, "chat.send")).toHaveLength(0);
  });

  it("the same answer sent again (a second dock submit) calls plan.retry no more", async () => {
    const f = fake();
    const offered = await f.turns.retryOffer("Planning stopped: boom");
    const toolCallId = offered.question?.toolCallId ?? "";

    await run(f.model, toolAnswer(toolCallId, RETRY_LABEL));
    await run(f.model, toolAnswer(toolCallId, RETRY_LABEL));

    expect(methods(f.calls, "plan.retry")).toHaveLength(1);
    expect(methods(f.calls, "chat.send")).toHaveLength(0);
  });

  it("an answer of the recovery card's Continue label calls plan.retry once and no chat turn", async () => {
    const f = fake();
    const offered = await f.turns.recoveryOffer("Resumed after a restart.", "recovery:proj-1:claim-7");

    await run(f.model, toolAnswer(offered.question?.toolCallId ?? "", CONTINUE_LABEL));

    expect(methods(f.calls, "plan.retry")).toHaveLength(1);
    expect(methods(f.calls, "chat.send")).toHaveLength(0);
  });

  it("an answer whose card id is unknown still runs planning when its label is a retry label", async () => {
    const f = fake();
    await run(f.model, toolAnswer("ef-r-unknown-1", RETRY_LABEL));
    expect(methods(f.calls, "plan.retry")).toHaveLength(1);
    expect(methods(f.calls, "chat.send")).toHaveLength(0);
  });

  it("the label typed as a message runs planning, not the chat model", async () => {
    const f = fake();
    await run(f.model, [{ role: "user", content: [{ type: "text", text: RETRY_LABEL }] }]);
    expect(methods(f.calls, "plan.retry")).toHaveLength(1);
    expect(methods(f.calls, "chat.send")).toHaveLength(0);
  });

  it("a real sentence that mentions the label is still the chat's message", async () => {
    const f = fake();
    await run(f.model, [{ role: "user", content: [{ type: "text", text: "continue with stripe payments" }] }]);
    expect(methods(f.calls, "plan.retry")).toHaveLength(0);
    expect(methods(f.calls, "chat.send")).toHaveLength(1);
  });
});
