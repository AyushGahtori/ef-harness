import { describe, expect, it } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import {
  DiscoveryFlow,
  acceptSummary,
  controlsFingerprint,
  readDiscoveryState,
  stageSummary,
} from "../src/server/discovery-controls.js";
import { parseStageArg } from "../src/server/commands.js";

/**
 * The discovery controls (MUST 2 accept-all, MUST 3 Autopilot, MUST 4 stage). The harnessd client is `FakeHarnessdClient`, a
 * named double that records calls and answers from a table the test can change between calls (a new card, a halt). The
 * daemon's engine (AutopilotDelegationEngine, StageDepthController) is covered by apps/daemon/tests/discovery and
 * apps/daemon/tests/discovery/discovery-controls.test.ts.
 */

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly opId?: string;
}

function FakeHarnessdClient(answers: Record<string, unknown>): { client: HarnessdClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    call: async (method: string, params: Record<string, unknown> = {}, options: { opId?: string } = {}) => {
      calls.push({ method, params, ...(options.opId ? { opId: options.opId } : {}) });
      const answer = answers[method];
      if (answer instanceof Error) throw answer;
      return answer ?? {};
    },
  };
  return { client: client as unknown as HarnessdClient, calls };
}

const controls = (overrides: Record<string, unknown> = {}) => ({
  stage: "mvp",
  stageLabel: "MVP",
  autopilot: { enabled: true, halted: false, haltReason: null, remainingBlockers: 0 },
  batchId: "batch-1",
  recommendedOpen: 2,
  mustAskOpen: 1,
  ...overrides,
});

function setup(answers: Record<string, unknown>) {
  const { client, calls } = FakeHarnessdClient(answers);
  const flow = new DiscoveryFlow({ client, log: () => undefined });
  return { flow, calls, answers };
}

describe("accept recommended (MUST 2)", () => {
  it("calls the same daemon path as /accept, with must-ask questions excluded, and counts what was accepted", async () => {
    const { flow, calls } = setup({
      "discovery.acceptRecommended": { delegatedCriterionIds: ["c1", "c2"], held: [{ criterionId: "auth" }] },
    });
    const result = await flow.acceptRecommended();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("discovery.acceptRecommended");
    expect(calls[0]?.params).toEqual({ scope: "open", includeMustAsk: false });
    expect(calls[0]?.opId).toMatch(/^gui-accept-/);
    expect(result.accepted).toBe(2);
    expect(result.heldMustAsk).toBe(1);
    expect(result.text).toBe("Accepted 2 recommended answers. 1 must-ask question stays open for you.");
  });

  it("says so when nothing was open, and when only must-ask questions remain", () => {
    expect(acceptSummary(0, 0)).toBe("Nothing was open to accept.");
    expect(acceptSummary(0, 2)).toBe("No recommended answers were left to accept. 2 must-ask questions stay open for you.");
    expect(acceptSummary(1, 0)).toBe("Accepted 1 recommended answer.");
  });
});

describe("Autopilot continuation (MUST 3)", () => {
  it("turning it on runs one pass, and the continuation does not repeat that pass while nothing has changed", async () => {
    const { flow, calls } = setup({ "discovery.controls": controls(), "discovery.autopilot": { autopilotState: { settledCriterionIds: ["c1"] } } });
    await flow.setAutopilot(true);
    await flow.continueAutopilot();
    expect(calls.filter((call) => call.method === "discovery.autopilot")).toHaveLength(1);
  });

  it("a new decision card (the fingerprint changes) starts one more pass", async () => {
    const answers: Record<string, unknown> = { "discovery.controls": controls(), "discovery.autopilot": { autopilotState: { settledCriterionIds: [] } } };
    const { flow, calls } = setup(answers);
    await flow.setAutopilot(true);
    answers["discovery.controls"] = controls({ batchId: "batch-2", recommendedOpen: 1 });
    await flow.continueAutopilot();
    const passes = calls.filter((call) => call.method === "discovery.autopilot");
    expect(passes).toHaveLength(2);
    expect(passes[1]?.params).toEqual({ enabled: true });
  });

  it("stops and asks at a must-ask: the halt is recorded, and nothing more runs until a person answers", async () => {
    const answers: Record<string, unknown> = {
      "discovery.controls": controls({ recommendedOpen: 0, mustAskOpen: 1 }),
      "discovery.autopilot": { autopilotState: { halted: true, haltReason: "must_ask", settledCriterionIds: [] } },
    };
    const { flow, calls } = setup(answers);
    await flow.setAutopilot(true);
    answers["discovery.controls"] = controls({ recommendedOpen: 0, mustAskOpen: 1, autopilot: { enabled: true, halted: true, haltReason: "must_ask", remainingBlockers: 1 } });
    await flow.continueAutopilot();
    await flow.continueAutopilot();
    expect(calls.filter((call) => call.method === "discovery.autopilot")).toHaveLength(1);
  });

  it("turning it off stops it immediately: no pass starts after the toggle, even when decisions are open", async () => {
    const answers: Record<string, unknown> = { "discovery.controls": controls(), "discovery.autopilot": { autopilotState: {} } };
    const { flow, calls } = setup(answers);
    await flow.setAutopilot(true);
    await flow.setAutopilot(false);
    answers["discovery.controls"] = controls({ batchId: "batch-9", recommendedOpen: 3 });
    await flow.continueAutopilot();
    const passes = calls.filter((call) => call.method === "discovery.autopilot");
    expect(passes.map((call) => call.params)).toEqual([{ enabled: true }, { enabled: false }]);
  });

  it("two card events at once run one pass, not two overlapping passes", async () => {
    const answers: Record<string, unknown> = {
      "discovery.controls": controls({ batchId: "batch-3" }),
      "discovery.autopilot": { autopilotState: { settledCriterionIds: [] } },
    };
    const { flow, calls } = setup(answers);
    await Promise.all([flow.continueAutopilot(), flow.continueAutopilot()]);
    expect(calls.filter((call) => call.method === "discovery.autopilot")).toHaveLength(1);
  });

  it("does nothing while the toggle is off in harnessd", async () => {
    const { flow, calls } = setup({ "discovery.controls": controls({ autopilot: { enabled: false, halted: false, haltReason: null, remainingBlockers: 0 } }) });
    await flow.continueAutopilot();
    expect(calls.map((call) => call.method)).toEqual(["discovery.controls"]);
  });
});

describe("project stage (MUST 4)", () => {
  it("accepts only prototype, mvp or production, and sends the stage to harnessd", async () => {
    const { flow, calls } = setup({ "discovery.setStage": { changed: true, label: "MVP", reopened: [] } });
    await expect(flow.setStage("beta")).rejects.toThrow("stage must be one of prototype, mvp, production");
    expect(calls).toEqual([]);
    await flow.setStage("mvp");
    expect(calls).toEqual([{ method: "discovery.setStage", params: { stage: "mvp" } }]);
  });

  it("the /stage argument parses the three stage words and nothing else", () => {
    expect(parseStageArg(" MVP ")).toBe("mvp");
    expect(parseStageArg("prototype")).toBe("prototype");
    expect(parseStageArg("beta")).toBeNull();
    expect(parseStageArg("")).toBeNull();
  });

  it("says whether the stage changed, and how many decisions reopened", () => {
    expect(stageSummary({ changed: false, label: "MVP", banner: null, reopened: [] })).toBe("The project stage is already MVP.");
    expect(stageSummary({ changed: true, label: "Production", banner: null, reopened: ["a", "b"] })).toBe(
      "Project stage set to Production. Future recommendations follow it. 2 decisions reopened for this stage.",
    );
  });
});

describe("reading discovery controls", () => {
  it("reads the state the status shows, and reads nothing from an unknown stage", () => {
    expect(readDiscoveryState({ stage: "enterprise" })).toBeNull();
    const state = readDiscoveryState(controls());
    expect(state).toEqual({
      stage: "mvp",
      stageLabel: "MVP",
      autopilot: { enabled: true, halted: false, haltReason: null, remainingBlockers: 0 },
      batchId: "batch-1",
      recommendedOpen: 2,
      mustAskOpen: 1,
    });
    expect(controlsFingerprint(state!)).toBe("mvp|batch-1|2|1");
  });
});
