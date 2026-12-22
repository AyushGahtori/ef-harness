import { describe, expect, it } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { PlanForms, RETRY_PLANNING } from "../src/server/forms.js";
import { milestoneFor } from "../src/server/progress.js";
import { registerCommands, type CommandHost, type CommandInvocation } from "../src/server/commands.js";
import { retryPlanning } from "../src/server/plan-flow.js";

/** A harnessd client double: records calls and answers `plan.retry` from `answer`. */
function client(answer: unknown): { client: HarnessdClient; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    client: {
      call: async (method: string) => {
        calls.push(method);
        return answer;
      },
    } as unknown as HarnessdClient,
  };
}

describe("Planning stopped: the way forward is always visible", () => {
  it("names /retry in the 'Planning stopped' line, whether or not the Retry button shows", () => {
    const milestone = milestoneFor({
      type: "pipeline.failed",
      seq: 7,
      payload: { stage: "planning", message: "Planning is taking longer than expected. Press Retry to run it again." },
    } as never);
    expect(milestone?.text).toContain("Planning stopped at planning");
    expect(milestone?.text).toContain("/retry");
  });

  it("falls back to a plain chat line with /retry when the Retry form cannot be created", async () => {
    const says: string[] = [];
    const logs: string[] = [];
    const forms = new PlanForms(
      client({}).client,
      {
        create: async () => {
          throw new Error("the form host is not ready");
        },
      },
      async (_session, text) => {
        says.push(text);
      },
      (event) => logs.push(event),
      { openSettings: () => undefined },
    );
    await expect(forms.offerRetry("ses-1", 3, "stopped")).resolves.toBeUndefined();
    expect(logs).toContain("form.retry_offer_failed");
    expect(says.join(" ")).toContain("/retry");
  });

  it("also falls back when the form comes back without an id", async () => {
    const says: string[] = [];
    const forms = new PlanForms(
      client({}).client,
      { create: async () => ({}) },
      async (_session, text) => {
        says.push(text);
      },
      () => undefined,
      { openSettings: () => undefined },
    );
    await forms.offerRetry("ses-1", 4, "stopped");
    expect(says.join(" ")).toContain("/retry");
  });

  it("offers the Retry button when the form is created, and the button runs plan.retry", async () => {
    const fake = client({ triggered: true, started: true, status: "running" });
    const says: string[] = [];
    const created: Array<Record<string, unknown>> = [];
    const forms = new PlanForms(
      fake.client,
      {
        create: async (input) => {
          created.push(input);
          return { id: "form-retry" };
        },
      },
      async (_session, text) => {
        says.push(text);
      },
      () => undefined,
      { openSettings: () => undefined },
    );
    await forms.offerRetry("ses-1", 5, "stopped");
    expect(created).toHaveLength(1);
    await forms.onOpenCodeEvent({ type: "form.replied", formID: "form-retry", answer: { decision: RETRY_PLANNING } });
    expect(fake.calls).toEqual(["snapshot.get", "plan.retry"]);
    expect(says.join(" ")).toContain("restarted");
  });
});

describe("slow and retrying stages", () => {
  it("says 'taking longer than usual' with the time so far, once per stage", () => {
    const slow = milestoneFor({ type: "pipeline.stage", seq: 9, payload: { stage: "planning", status: "slow", elapsedMs: 150_000, silentMs: 120_000 } } as never);
    expect(slow?.text).toMatch(/taking longer than usual/);
    expect(slow?.text).toContain("3 min so far");
    expect(slow?.key).toBe("stage:planning:slow");
  });
  it("tells the person the stuck part is restarting and finished work is kept", () => {
    const retry = milestoneFor({ type: "pipeline.stage", seq: 10, payload: { stage: "planning", status: "retrying", message: "Planning stalled. Restarting only the stuck part; finished work is kept." } } as never);
    expect(retry?.text).toContain("finished work is kept");
  });
  it("does not turn the heartbeat into chat noise", () => {
    expect(milestoneFor({ type: "pipeline.stage", seq: 11, payload: { stage: "planning", status: "running", elapsedMs: 5_000 } } as never)).toBeNull();
  });
  it("shows the failure packet and the log path on a stopped stage", () => {
    const failed = milestoneFor({ type: "pipeline.failed", seq: 12, payload: { stage: "planning", message: "boom.", failurePacketPath: "C:/p/failures/1.json" } } as never);
    expect(failed?.text).toContain("Details: C:/p/failures/1.json");
  });
});

describe("/retry", () => {
  it("runs plan.retry and says planning restarted from where it stopped", async () => {
    const fake = client({ triggered: true, started: true, status: "running" });
    await expect(retryPlanning(fake.client)).resolves.toEqual({
      triggered: true,
      message: expect.stringContaining("from where it stopped"),
    });
    expect(fake.calls).toEqual(["plan.retry"]);
  });

  it("says so when planning is already running", async () => {
    const fake = client({ started: false, alreadyRunning: true });
    const result = await retryPlanning(fake.client);
    expect(result.triggered).toBe(false);
    expect(result.message).toMatch(/already running/i);
  });

  it("is a registered slash command that reaches harnessd", async () => {
    const fake = client({ triggered: true, started: true, status: "running" });
    const commands = new Map<string, { execute: (input: CommandInvocation) => Promise<void> }>();
    const spoken: string[] = [];
    const host = {
      client: fake.client,
      turns: {},
      log: () => undefined,
      directory: "C:/work",
      ensureProject: async () => undefined,
      speak: async (_session: string, outcome: { text?: string }) => {
        spoken.push(outcome.text ?? "");
      },
    } as unknown as CommandHost;
    registerCommands({ add: (definition) => commands.set(definition.name, definition) } as never, host);
    await commands.get("retry")?.execute({ sessionID: "ses-1" });
    expect(fake.calls).toEqual(["plan.retry"]);
    expect(spoken.join(" ")).toContain("from where it stopped");
  });
});
