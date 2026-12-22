import { describe, expect, it } from "vitest";
import { ActionForms, type FormApi } from "../src/server/action-forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import type { ProjectMap } from "../src/server/project-map.js";
import {
  APPLY_STEERING,
  CANCEL_STEERING,
  CANNOT_CHECK_TEXT,
  SteeringPreviewFlow,
  describeSteeringPreview,
  readSteeringPreview,
} from "../src/server/steering-preview-flow.js";
import { EfTurns, type Storage, type TurnOutcome } from "../src/server/turn.js";

/**
 * Mid-build change card (MUST 4). The harnessd client is a named double that answers from a table and records every call.
 * The daemon side (chat.preview) is covered by apps/daemon/tests/steering/steering-preview.test.ts.
 */

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly timeoutMs?: number;
}

function FakeHarnessdClient(answers: Record<string, unknown | Error>): { client: HarnessdClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    call: async (method: string, params: Record<string, unknown> = {}, options?: { timeoutMs?: number }) => {
      calls.push({ method, params, ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}) });
      // A build is running unless a test says otherwise: the gate only protects a running build (BUG-031).
      const answer = answers[method] ?? (method === "daemon.status" ? { buildRunning: true } : {});
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { client: client as unknown as HarnessdClient, calls };
}

const HELD = {
  affectedTasks: [{ taskId: "task-auth", featureId: "login" }],
  unaffectedTasks: ["task-billing"],
  control: null,
};
const NOTHING_HELD = { affectedTasks: [], unaffectedTasks: ["task-auth", "task-billing"], control: null };
const PAUSE = { affectedTasks: [], unaffectedTasks: [], control: "pause" };
const CHANGE = "Change authentication flow to use magic links";

const reply = (formID: string, decision: string) => ({ type: "form.replied", formID, answer: { decision } });

function setup(answers: Record<string, unknown | Error>, applyOutcome: TurnOutcome = { text: "Applied to the build." }) {
  const { client, calls } = FakeHarnessdClient(answers);
  const created: Array<Record<string, unknown>> = [];
  const posted: Array<{ sessionID: string; outcome: TurnOutcome }> = [];
  const applied: Array<{ sessionID: string; text: string }> = [];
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
  const flow = new SteeringPreviewFlow({
    client,
    forms,
    post: async (sessionID, outcome) => {
      posted.push({ sessionID, outcome });
    },
    apply: async (sessionID, text) => {
      applied.push({ sessionID, text });
      return applyOutcome;
    },
    log: () => undefined,
  });
  return { flow, forms, calls, created, posted, applied };
}

/** The description the card shows, read from the form that was opened. */
function cardDescription(created: Array<Record<string, unknown>>): string | undefined {
  const fields = created[0]?.fields as Array<{ description?: string }> | undefined;
  return fields?.[0]?.description;
}

describe("readSteeringPreview and describeSteeringPreview", () => {
  it("reads a well-formed preview and refuses anything else", () => {
    expect(readSteeringPreview(null)).toBeNull();
    expect(readSteeringPreview({ affectedTasks: "task-auth", unaffectedTasks: [] })).toBeNull();
    expect(readSteeringPreview(HELD)).toEqual({
      affectedTasks: [{ taskId: "task-auth", featureId: "login" }],
      unaffectedTasks: ["task-billing"],
      control: null,
      removes: false,
    });
  });

  it("says what changes, and that running tasks keep running with a follow-up task", () => {
    expect(describeSteeringPreview(readSteeringPreview(HELD)!)).toBe(
      "Changes: task-auth (feature login). Tasks not started yet get the change. Tasks already running keep running and get a follow-up task. Not affected: task-billing.",
    );
  });

  it("says when the whole build pauses or stops", () => {
    expect(describeSteeringPreview(readSteeringPreview(PAUSE)!)).toContain("Pauses the whole build");
    expect(describeSteeringPreview(readSteeringPreview({ ...PAUSE, control: "stop" })!)).toContain("Stops the whole build");
  });
});

describe("steering preview gate (SteeringPreviewFlow)", () => {
  it("a change that holds a task opens one card and sends nothing to the build until Apply", async () => {
    const { flow, forms, calls, created, applied } = setup({ "chat.preview": HELD });
    const outcome = await flow.gate("s1", `  ${CHANGE}  `);
    expect(outcome?.text).toBe("Waiting for your Apply or Cancel on that change. Nothing has changed in the build yet.");
    expect(calls.map((call) => call.method)).toEqual(["daemon.status", "chat.preview"]);
    expect(calls[1]?.params).toEqual({ text: CHANGE });
    expect(calls[1]?.timeoutMs).toBe(15_000);
    expect(created).toHaveLength(1);
    expect(created[0]?.metadata).toEqual({ kind: "ef.steering_preview" });
    expect(cardDescription(created)).toBe("Changes: task-auth (feature login). Tasks not started yet get the change. Tasks already running keep running and get a follow-up task. Not affected: task-billing.");
    expect(forms.pendingCount).toBe(1);
    expect(applied).toEqual([]);
  });

  it("Apply sends the same text through the real steering path once, and the card cannot apply twice", async () => {
    const { flow, forms, applied, posted } = setup({ "chat.preview": HELD });
    await flow.gate("s1", CHANGE);
    expect(await forms.onOpenCodeEvent(reply("form-1", APPLY_STEERING))).toBe(true);
    expect(applied).toEqual([{ sessionID: "s1", text: CHANGE }]);
    expect(posted).toEqual([{ sessionID: "s1", outcome: { text: "Applied to the build." } }]);
    expect(await forms.onOpenCodeEvent(reply("form-1", APPLY_STEERING))).toBe(false);
    expect(applied).toHaveLength(1);
  });

  it("Cancel sends nothing to the build and says so", async () => {
    const { flow, forms, applied, posted } = setup({ "chat.preview": HELD });
    await flow.gate("s1", CHANGE);
    await forms.onOpenCodeEvent(reply("form-1", CANCEL_STEERING));
    expect(applied).toEqual([]);
    expect(posted).toEqual([{ sessionID: "s1", outcome: { text: "Steering change cancelled. Nothing was applied to the build." } }]);
  });

  it("an Apply whose send raises a question keeps the question card in the transcript", async () => {
    const question = { toolCallId: "ef-q-1", input: { questions: [] } as never };
    const { flow, forms, posted } = setup({ "chat.preview": HELD }, { text: "Which login provider?", question });
    await flow.gate("s1", CHANGE);
    await forms.onOpenCodeEvent(reply("form-1", APPLY_STEERING));
    expect(posted[0]?.outcome.question?.toolCallId).toBe("ef-q-1");
  });

  it("a question or an addition (nothing held, nothing paused) is sent through with no card", async () => {
    const { flow, calls, created, applied } = setup({ "chat.preview": NOTHING_HELD });
    expect(await flow.gate("s1", "What is the current build status?")).toBeNull();
    expect(calls.map((call) => call.method)).toEqual(["daemon.status", "chat.preview"]);
    expect(created).toEqual([]);
    expect(applied).toEqual([]);
  });

  it("a whole-build pause opens the card even when no task is named", async () => {
    const { flow, created, applied } = setup({ "chat.preview": PAUSE });
    const outcome = await flow.gate("s1", "pause build");
    expect(outcome?.text).toBe("Waiting for your Apply or Cancel on that change. Nothing has changed in the build yet.");
    expect(created).toHaveLength(1);
    expect(cardDescription(created)).toContain("Pauses the whole build");
    expect(applied).toEqual([]);
  });

  it("a preview that errors holds the message: nothing is applied and no card opens", async () => {
    const { flow, created, applied } = setup({ "chat.preview": new Error("daemon timed out") });
    expect((await flow.gate("s1", CHANGE))?.text).toBe(CANNOT_CHECK_TEXT);
    expect(created).toEqual([]);
    expect(applied).toEqual([]);
  });

  it("a preview reply that is not a preview also holds the message (fails closed)", async () => {
    const { flow, created, applied } = setup({ "chat.preview": { reply: "ok" } });
    expect((await flow.gate("s1", CHANGE))?.text).toBe(CANNOT_CHECK_TEXT);
    expect(created).toEqual([]);
    expect(applied).toEqual([]);
  });

  it("an empty message is not previewed at all", async () => {
    const { flow, calls } = setup({ "chat.preview": HELD });
    expect(await flow.gate("s1", "   ")).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("EfTurns steering gate", () => {
  /** Real turns, real flow, one shared client double: the gate, the card, and Apply's send all go through the same calls. */
  function wired(answers: Record<string, unknown | Error>) {
    const { client, calls } = FakeHarnessdClient(answers);
    const projects = {
      workItemFor: () => undefined,
      ensureOpen: async () => undefined,
      invalidate: () => undefined,
    } as unknown as ProjectMap;
    const storage: Storage = { get: async () => undefined, set: async () => undefined };
    const turns = new EfTurns(client, projects, storage, () => undefined);
    const forms = new ActionForms({ create: async () => ({ id: "form-1" }) } satisfies FormApi, () => undefined, async () => undefined);
    const posted: TurnOutcome[] = [];
    const flow = new SteeringPreviewFlow({
      client,
      forms,
      post: async (_sessionID, outcome) => {
        posted.push(outcome);
      },
      apply: (sessionID, text) => turns.userText(sessionID, text, "steer-apply-1", { skipSteeringGate: true }),
      log: () => undefined,
    });
    turns.steeringGate = (sessionID, text) => flow.gate(sessionID, text);
    return { turns, calls, forms, posted };
  }

  it("a held message never reaches chat.send; Apply sends it once, skipping the gate", async () => {
    const { turns, calls, forms, posted } = wired({ "chat.preview": HELD, "chat.send": { reply: "Applied.", turnId: "t1" } });
    const held = await turns.userText("s1", CHANGE, "op-1");
    expect(held.text).toBe("Waiting for your Apply or Cancel on that change. Nothing has changed in the build yet.");
    expect(calls.map((call) => call.method)).toEqual(["daemon.status", "chat.preview"]);

    await forms.onOpenCodeEvent(reply("form-1", APPLY_STEERING));
    expect(calls.map((call) => call.method)).toEqual(["daemon.status", "chat.preview", "chat.send"]);
    expect(calls[2]?.params).toMatchObject({ text: CHANGE, op_id: "steer-apply-1" });
    expect(posted).toEqual([expect.objectContaining({ text: "Applied." })]);
  });

  it("a message with nothing held goes through to chat.send with no card", async () => {
    const { turns, calls, forms } = wired({ "chat.preview": NOTHING_HELD, "chat.send": { reply: "Noted.", turnId: "t2" } });
    const outcome = await turns.userText("s1", "What is the build status?", "op-2");
    expect(outcome.text).toBe("Noted.");
    expect(calls.map((call) => call.method)).toEqual(["daemon.status", "chat.preview", "chat.send"]);
    expect(forms.pendingCount).toBe(0);
  });

  it("with no gate wired, the message goes straight to chat.send without a preview", async () => {
    const { client, calls } = FakeHarnessdClient({ "chat.send": { reply: "Sent.", turnId: "t3" } });
    const projects = { workItemFor: () => undefined, ensureOpen: async () => undefined, invalidate: () => undefined } as unknown as ProjectMap;
    const storage: Storage = { get: async () => undefined, set: async () => undefined };
    const turns = new EfTurns(client, projects, storage, () => undefined);
    await turns.userText("s1", CHANGE, "op-3");
    expect(calls.map((call) => call.method)).toEqual(["chat.send"]);
  });
});
