import { describe, expect, it } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import { CONTINUE_LABEL, EfTurns, RETRY_LABEL, type Storage } from "../src/server/turn.js";

// B10.3: the card of a run resumed after a restart offers Continue and Retry from where it stopped. Both run plan.retry once.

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
        return { projects: [{ projectId: "proj-1", workspaceDir: "/repo", title: "Repo", phase: "planning" }] };
      }
      return method === "plan.retry" ? { triggered: true, message: "Planning restarted." } : {};
    },
    on: () => undefined,
    off: () => undefined,
    registerHost: () => undefined,
  } as unknown as HarnessdClient;
  const turns = new EfTurns(client, new ProjectMap(client, "/repo", noopLog), memoryStorage(), noopLog);
  return { turns, calls };
}

const planRetryCalls = (calls: Array<{ method: string }>) => calls.filter((call) => call.method === "plan.retry");

describe("the recovered run's card (B10.3)", () => {
  it("offers Continue and Retry from where it stopped", async () => {
    const { turns } = fake();
    const offered = await turns.recoveryOffer("Planning was resumed after a restart.", "recovery:proj-1:claim-1");
    const labels = offered.question?.input.questions[0]?.options.map((option) => option.label);
    expect(labels).toEqual([CONTINUE_LABEL, RETRY_LABEL]);
    expect(turns.cardShownFor("recovery:proj-1:claim-1")).toBe(true);
  });

  it("picking Continue calls plan.retry once, and a repeated answer calls it no more", async () => {
    const { turns, calls } = fake();
    const offered = await turns.recoveryOffer("Resumed.", "recovery:proj-1:claim-2");
    const toolCallId = offered.question?.toolCallId ?? "";

    const first = await turns.answers("ses-1", toolCallId, CONTINUE_LABEL);
    await turns.answers("ses-1", toolCallId, CONTINUE_LABEL);

    expect(planRetryCalls(calls)).toHaveLength(1);
    expect(first.text).not.toContain("stays stopped");
  });

  it("picking Retry from where it stopped runs the same plan.retry", async () => {
    const { turns, calls } = fake();
    const offered = await turns.recoveryOffer("Resumed.", "recovery:proj-1:claim-3");
    await turns.answers("ses-1", offered.question?.toolCallId ?? "", RETRY_LABEL);
    expect(planRetryCalls(calls)).toHaveLength(1);
  });
});
