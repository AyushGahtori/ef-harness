import { describe, expect, it } from "vitest";
import { ActionForms, type FormApi } from "../src/server/action-forms.js";
import { DiscoveryFlow } from "../src/server/discovery-controls.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { APPLY_STEERING, SteeringPreviewFlow } from "../src/server/steering-preview-flow.js";
import { RESUME, offerWelcomeBack, readWelcomeBack } from "../src/server/welcome-back.js";
import type { TurnOutcome } from "../src/server/turn.js";

/**
 * Autopilot toggled while an action form is open (MUST 6). Autopilot answers discovery decisions only. An open action form
 * (a steering card, the welcome-back) belongs to its own handler, and toggling Autopilot must leave it waiting and must not
 * run its action. The harnessd client is a named double that records every call.
 */

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function FakeHarnessdClient(answers: Record<string, unknown>): { client: HarnessdClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "offer.claim") return { claimed: true };
      const answer = answers[method] ?? {};
      if (answer instanceof Error) throw answer;
      return answer;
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
  mustAskOpen: 0,
  ...overrides,
});

const HELD = { affectedTasks: [{ taskId: "task-auth", featureId: "login" }], unaffectedTasks: ["task-billing"], control: null };
const CHANGE = "Change authentication flow to use magic links";

function windowWithForms() {
  const created: Array<Record<string, unknown>> = [];
  const forms = new ActionForms(
    {
      create: async (input) => {
        created.push(input);
        return { id: `form-${String(created.length)}` };
      },
    } satisfies FormApi,
    () => undefined,
    async () => undefined,
  );
  return { forms, created };
}

const reply = (formID: string, decision: string) => ({ type: "form.replied", formID, answer: { decision } });

describe("Autopilot toggled while an action form is open (MUST 6)", () => {
  it("turning Autopilot on and off while a steering card is open leaves the card waiting and applies nothing", async () => {
    const { client, calls } = FakeHarnessdClient({
      "daemon.status": { buildRunning: true },
      "chat.preview": HELD,
      "discovery.controls": controls(),
      "discovery.autopilot": { autopilotState: { settledCriterionIds: [] } },
    });
    const { forms, created } = windowWithForms();
    const applied: string[] = [];
    const steering = new SteeringPreviewFlow({
      client,
      forms,
      post: async () => undefined,
      apply: async (_sessionID, text): Promise<TurnOutcome> => {
        applied.push(text);
        return { text: "Applied." };
      },
      log: () => undefined,
    });
    const discovery = new DiscoveryFlow({ client, log: () => undefined });

    // The gate reads the build state first (B2): a build is running, so the change is held.
    expect(await steering.gate("s1", CHANGE)).not.toBeNull();
    expect(created).toHaveLength(1);

    await discovery.setAutopilot(true);
    await discovery.continueAutopilot();
    await discovery.setAutopilot(false);

    expect(applied).toEqual([]);
    expect(forms.pendingCount).toBe(1);
    expect(calls.map((call) => call.method)).not.toContain("chat.send");

    // The card still works after the toggles, and Apply sends the change exactly once.
    await forms.onOpenCodeEvent(reply("form-1", APPLY_STEERING));
    expect(applied).toEqual([CHANGE]);
    expect(forms.pendingCount).toBe(0);
  });

  it("turning Autopilot on while the welcome-back is open does not resume the build; Resume still runs it once", async () => {
    const { client, calls } = FakeHarnessdClient({
      "discovery.controls": controls(),
      "discovery.autopilot": { autopilotState: { settledCriterionIds: [] } },
      "build.resume": { resumedBuildStatus: "RUNNING" },
    });
    const { forms, created } = windowWithForms();
    const said: string[] = [];
    const say = async (_sessionID: string, text: string) => {
      said.push(text);
    };
    const view = readWelcomeBack({
      showWelcome: true,
      blockedUntilResume: true,
      activeBuildWork: true,
      projectName: "Shop",
      lastActiveLabel: "yesterday",
      interruptedTaskIds: ["task-1"],
    })!;
    const discovery = new DiscoveryFlow({ client, log: () => undefined });

    expect(await offerWelcomeBack({ client, forms, say }, "s1", view)).toBe("form-1");
    expect(created).toHaveLength(1);

    await discovery.setAutopilot(true);
    await discovery.continueAutopilot();
    await discovery.setAutopilot(false);

    expect(calls.map((call) => call.method)).not.toContain("build.resume");
    expect(forms.pendingCount).toBe(1);

    await forms.onOpenCodeEvent(reply("form-1", RESUME));
    expect(calls.filter((call) => call.method === "build.resume")).toHaveLength(1);
    expect(said).toEqual(["Build RUNNING."]);
  });
});
