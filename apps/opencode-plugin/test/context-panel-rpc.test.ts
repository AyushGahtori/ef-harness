import { describe, expect, it } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { DiscoveryFlow } from "../src/server/discovery-controls.js";
import { createRpcHandlers, type RpcHandlerPorts } from "../src/server/rpc-handlers.js";

/**
 * The server side of the EF Context panel (`contextPanel`, `changeAnswer`), run against a recording fake of the
 * harnessd client. Each method is answered from a table; an Error answer makes that call throw.
 */

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly opId?: string;
}

function fakeClient(answers: Record<string, unknown>) {
  const calls: Call[] = [];
  const client = {
    connected: true,
    sequence: 7,
    call: async (
      method: string,
      params: Record<string, unknown> = {},
      options: { opId?: string } = {},
    ) => {
      calls.push({ method, params, ...(options.opId ? { opId: options.opId } : {}) });
      const answer = answers[method];
      if (answer instanceof Error) throw answer;
      if (typeof answer === "function")
        return (answer as (p: Record<string, unknown>) => unknown)(params);
      return answer ?? {};
    },
  };
  return { client, calls };
}

function handlersWith(answers: Record<string, unknown>) {
  const { client, calls } = fakeClient(answers);
  const logs: string[] = [];
  const ports = {
    client,
    projects: {
      projectId: "p1",
      project: { title: "Ledger app", phase: "planning" },
      sessionIDs: new Set<string>(),
    },
    log: (event: string) => {
      logs.push(event);
    },
    directory: "C:/work/app",
    ensureProject: async () => ({}),
    emitOpenPanel: async () => undefined,
    backend: () => ({
      state: "ready",
      attempt: 1,
      maxAutoAttempts: 3,
      reason: null,
      code: null,
      nextRetryAt: null,
      autoRetry: true,
    }),
    retryBackend: async () => ({
      state: "ready",
      attempt: 1,
      maxAutoAttempts: 3,
      reason: null,
      code: null,
      nextRetryAt: null,
      autoRetry: true,
    }),
    discovery: new DiscoveryFlow({
      client: client as unknown as HarnessdClient,
      log: () => undefined,
    }),
  } as unknown as RpcHandlerPorts;
  const handlers = createRpcHandlers(ports);
  return { handlers, calls, logs };
}

const swarmHead = {
  projectId: "p1",
  events: [],
  nextAfterSeq: 0,
  latestSeq: 3,
  hasMore: false,
  skipped: [],
};
const swarmWithFill = (fill: number) => ({
  projectId: "p1",
  events: [{ seq: 3, projectId: "p1", event: { t: "context.updated", at: 3, fill, items: [] } }],
  nextAfterSeq: 3,
  latestSeq: 3,
  hasMore: false,
  skipped: [],
});
const qa = {
  entries: [
    {
      criterionId: "auth",
      question: "Who signs in?",
      answer: "Email",
      status: "settled",
      basis: "explicit",
      recommended: false,
      chosenForYou: false,
      mustAsk: true,
    },
  ],
};

describe("contextPanel", () => {
  it("returns the status, the context fill and the discovery questions for an EF project", async () => {
    const swarm = (params: Record<string, unknown>) =>
      params.limit === 1 ? swarmHead : swarmWithFill(0.37);
    const { handlers, calls } = handlersWith({
      "context.fill": { percent: 37, updatedAt: 1000 },
      "swarm.events.since": swarm,
      "discovery.qa": qa,
      "budget.status": { spentMicroUsd: 20_000 },
      "models.roles.get": { roles: { planner: "m" } },
      "connections.list": [{ id: "c1" }],
    });

    const panel = await handlers.contextPanel();

    expect(panel.status.projectId).toBe("p1");
    expect(panel.status.budget.usdSpent).toBeCloseTo(0.02);
    expect(panel.fill).toBeCloseTo(0.37);
    expect(panel.questions).toEqual([
      {
        criterionId: "auth",
        question: "Who signs in?",
        answer: "Email",
        status: "settled",
        basis: "explicit",
        recommended: false,
        chosenForYou: false,
        mustAsk: true,
      },
    ]);
    expect(calls.map((call) => call.method)).toContain("discovery.qa");
  });

  it("reports the fill and the questions as not reported when harnessd cannot answer for them", async () => {
    const { handlers, logs } = handlersWith({
      "swarm.events.since": new Error("swarm log unavailable"),
      "discovery.qa": new Error("discovery not ready"),
      "budget.status": {},
      "models.roles.get": {},
      "connections.list": [],
    });

    const panel = await handlers.contextPanel();

    expect(panel.fill).toBeNull();
    expect(panel.questions).toBeNull();
    expect(logs).toEqual(
      expect.arrayContaining(["rpc.context_fill_failed", "rpc.discovery_qa_failed"]),
    );
  });

  it("asks for nothing when the folder has no EF project", async () => {
    const { client, calls } = fakeClient({
      "budget.status": {},
      "models.roles.get": {},
      "connections.list": [],
    });
    const handlers = createRpcHandlers({
      client: client as unknown as HarnessdClient,
      projects: { projectId: null, project: null, sessionIDs: new Set<string>() } as never,
      log: () => undefined,
      directory: "C:/work/empty",
      ensureProject: async () => ({}),
      emitOpenPanel: async () => undefined,
      backend: () => ({
        state: "ready",
        attempt: 1,
        maxAutoAttempts: 3,
        reason: null,
        code: null,
        nextRetryAt: null,
        autoRetry: true,
      }),
      retryBackend: async () => ({}) as never,
      discovery: new DiscoveryFlow({
        client: client as unknown as HarnessdClient,
        log: () => undefined,
      }),
    } as RpcHandlerPorts);

    const panel = await handlers.contextPanel();

    expect(panel).toMatchObject({ fill: null, questions: null, status: { projectId: null } });
    expect(
      calls.some((call) => call.method === "discovery.qa" || call.method === "swarm.events.since"),
    ).toBe(false);
  });
});

describe("changeAnswer", () => {
  it("sends the answer through discovery.answer, keyed by the criterion id, with an operation id", async () => {
    const { handlers, calls } = handlersWith({ "discovery.answer": { accepted: true } });

    const result = await handlers.changeAnswer({ criterionId: " auth ", freeText: "  Passkey  " });

    expect(result).toEqual({ accepted: true });
    const answer = calls.find((call) => call.method === "discovery.answer");
    expect(answer?.params).toEqual({ questionId: "auth", freeText: "Passkey" });
    expect(answer?.opId).toMatch(/^gui-answer-/);
  });

  it("refuses an empty answer, an answer over 4000 characters, and a missing criterion, without calling harnessd", async () => {
    const { handlers, calls } = handlersWith({ "discovery.answer": { accepted: true } });

    await expect(handlers.changeAnswer({ criterionId: "auth", freeText: "   " })).rejects.toThrow(
      "The answer is empty.",
    );
    await expect(
      handlers.changeAnswer({ criterionId: "auth", freeText: "x".repeat(4_001) }),
    ).rejects.toThrow("4000");
    await expect(handlers.changeAnswer({ freeText: "Email" })).rejects.toThrow(
      "criterionId is required",
    );
    expect(calls.some((call) => call.method === "discovery.answer")).toBe(false);
  });
});
