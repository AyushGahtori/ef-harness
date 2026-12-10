import { describe, expect, it } from "vitest";
import { ActionForms, type FormApi } from "../src/server/action-forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { registerCommands, type CommandHost, type CommandInvocation } from "../src/server/commands.js";
import {
  FixMyselfFlow,
  NOT_YET,
  VERIFY_FIX,
  describeFixResult,
  parseTaskArg,
  readFixResult,
  readFixStatus,
} from "../src/server/fix-myself-flow.js";

/**
 * `/fix-myself` (MUST 2). The harnessd client is a named double that answers from a table and records each call. The daemon
 * side (humanFix.start, humanFix.status over the integrator's HumanFixFlowEngine) is covered by
 * apps/daemon/tests/rpc/human-fix-rpc.test.ts.
 */

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function FakeHarnessdClient(answers: Record<string, unknown | Error>): { client: HarnessdClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      const answer = answers[method] ?? {};
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { client: client as unknown as HarnessdClient, calls };
}

const FOUND = { found: true, taskId: "T-4", state: "HUMAN_OWNED", verificationStatus: "", humanAuthoredPaths: [], overriddenCheckIds: [] };
const PASS = {
  status: "pass",
  taskId: "T-4",
  commitSha: "9f1c2aa0e4b7d3c1a2b3c4d5e6f7a8b9c0d1e2f3",
  checked: [
    { id: "typecheck", label: "typecheck", ok: true, detail: null },
    { id: "unit", label: "unit tests", ok: true, detail: null },
  ],
  failedCheckIds: [],
  reason: "Every clean check passed.",
};
const FAIL = {
  status: "fail",
  taskId: "T-4",
  commitSha: "9f1c2aa0e4b7d3c1a2b3c4d5e6f7a8b9c0d1e2f3",
  checked: [
    { id: "typecheck", label: "typecheck", ok: true, detail: null },
    { id: "unit", label: "unit tests", ok: false, detail: "expected 422, got 200" },
  ],
  failedCheckIds: ["unit"],
  reason: "Failed checks: unit.",
};

function setup(answers: Record<string, unknown | Error>) {
  const { client, calls } = FakeHarnessdClient(answers);
  const created: Array<Record<string, unknown>> = [];
  const says: string[] = [];
  const failures: string[] = [];
  const forms = new ActionForms(
    {
      create: async (input) => {
        created.push(input);
        return { id: `form-${String(created.length)}` };
      },
    } satisfies FormApi,
    () => undefined,
    async (_sessionID, message) => {
      failures.push(message);
    },
  );
  const flow = new FixMyselfFlow({
    client,
    forms,
    say: async (_sessionID, text) => {
      says.push(text);
    },
  });
  return { flow, forms, calls, created, says, failures };
}

const reply = (formID: string, decision: string) => ({ type: "form.replied", formID, answer: { decision } });

describe("/fix-myself argument and result reading", () => {
  it("takes one task id token and refuses anything else", () => {
    expect(parseTaskArg("T-4")).toBe("T-4");
    expect(parseTaskArg("  feature_2.task-9 ")).toBe("feature_2.task-9");
    expect(parseTaskArg("")).toBeNull();
    expect(parseTaskArg("T-4 and T-5")).toBeNull();
  });

  it("reads a well-formed result and refuses anything else", () => {
    expect(readFixResult(null)).toBeNull();
    expect(readFixResult({ status: "maybe", taskId: "T-4", commitSha: "x" })).toBeNull();
    expect(readFixResult(PASS)?.checked).toHaveLength(2);
    expect(readFixStatus({})).toEqual({ found: false, taskId: "", state: null, verificationStatus: null });
  });

  it("the pass card says the commit is verified and lists each check that ran", () => {
    const text = describeFixResult(readFixResult(PASS)!);
    expect(text).toContain("T-4 passed every clean check. Commit 9f1c2aa0 holds your edits and is verified.");
    expect(text).toContain("- typecheck: ok");
    expect(text).toContain("- unit tests: ok");
  });

  it("the fail card names the failed checks, says the commit is not verified, and shows what the failed check found", () => {
    const text = describeFixResult(readFixResult(FAIL)!);
    expect(text).toContain("T-4 did not pass clean verification: unit.");
    expect(text).toContain("it is not verified yet");
    expect(text).toContain("- unit tests: FAILED (expected 422, got 200)");
  });

  it("a result that checked nothing says so", () => {
    const text = describeFixResult({ ...readFixResult(PASS)!, checked: [] });
    expect(text).toContain("Checked: nothing ran.");
  });
});

describe("/fix-myself flow", () => {
  it("with no task id, says how to use the command and calls nothing", async () => {
    const { flow, calls, created } = setup({});
    expect(await flow.start("s1", "")).toBe("Say /fix-myself with the task id, for example /fix-myself T-4.");
    expect(calls).toEqual([]);
    expect(created).toEqual([]);
  });

  it("a task that is not waiting for a human fix is said so, and no form opens", async () => {
    const { flow, calls, created } = setup({ "humanFix.status": { found: false, taskId: "T-9" } });
    expect(await flow.start("s1", "T-9")).toBe("No task T-9 is waiting for a human fix.");
    expect(calls.map((call) => call.method)).toEqual(["humanFix.status"]);
    expect(created).toEqual([]);
  });

  it("a known task opens one verify card; nothing is committed until Verify is answered", async () => {
    const { flow, calls, created, forms } = setup({ "humanFix.status": FOUND, "humanFix.start": PASS });
    expect(await flow.start("s1", "T-4")).toBe("Waiting for your answer on the verify card for T-4. Nothing has been committed yet.");
    expect(created).toHaveLength(1);
    expect(created[0]?.metadata).toEqual({ kind: "ef.fix_myself" });
    expect(calls.map((call) => call.method)).toEqual(["humanFix.status"]);
    expect(forms.pendingCount).toBe(1);
  });

  it("Not yet commits nothing and says the edits are still as they were", async () => {
    const { flow, calls, says, forms } = setup({ "humanFix.status": FOUND, "humanFix.start": PASS });
    await flow.start("s1", "T-4");
    await forms.onOpenCodeEvent(reply("form-1", NOT_YET));
    expect(calls.map((call) => call.method)).not.toContain("humanFix.start");
    expect(says).toEqual(["Nothing was committed for T-4. Your edits are still as you left them."]);
  });

  it("Verify runs humanFix.start once, from the chat entry, and posts the pass card", async () => {
    const { flow, calls, says, forms } = setup({ "humanFix.status": FOUND, "humanFix.start": PASS });
    await flow.start("s1", "T-4");
    await forms.onOpenCodeEvent(reply("form-1", VERIFY_FIX));
    const starts = calls.filter((call) => call.method === "humanFix.start");
    expect(starts).toHaveLength(1);
    expect(starts[0]?.params).toEqual({ taskId: "T-4", entry: "chat" });
    expect(says.at(-1)).toContain("passed every clean check");
  });

  it("a failed verification posts the fail card with what was checked", async () => {
    const { flow, says, forms } = setup({ "humanFix.status": FOUND, "humanFix.start": FAIL });
    await flow.start("s1", "T-4");
    await forms.onOpenCodeEvent(reply("form-1", VERIFY_FIX));
    expect(says.at(-1)).toContain("did not pass clean verification: unit");
    expect(says.at(-1)).toContain("- unit tests: FAILED");
  });

  it("a daemon error on Verify reaches the session as a message, and nothing is marked verified", async () => {
    const { flow, says, failures, forms } = setup({ "humanFix.status": FOUND, "humanFix.start": new Error("task T-4 not found") });
    await flow.start("s1", "T-4");
    await forms.onOpenCodeEvent(reply("form-1", VERIFY_FIX));
    expect(failures).toEqual(["That did not go through: task T-4 not found"]);
    expect(says).toEqual([]);
  });

  it("a Verify answer that is not a result says nothing is marked verified", async () => {
    const { flow, says, forms } = setup({ "humanFix.status": FOUND, "humanFix.start": { unexpected: true } });
    await flow.start("s1", "T-4");
    await forms.onOpenCodeEvent(reply("form-1", VERIFY_FIX));
    expect(says).toEqual(["The check for T-4 returned no result, so nothing is marked verified."]);
  });
});

describe("/fix-myself command routing", () => {
  it("the command passes its argument to the flow and posts the words it returns", async () => {
    const { flow, created } = setup({ "humanFix.status": FOUND });
    const commands = new Map<string, { execute: (input: CommandInvocation) => Promise<void> }>();
    const spoken: string[] = [];
    // The command host is cast: /fix-myself reads only ensureProject, log, speak and its own flow.
    const host = {
      fixMyself: flow,
      ensureProject: async () => undefined,
      log: () => undefined,
      speak: async (_sessionID: string, outcome: { text: string }) => {
        spoken.push(outcome.text);
      },
    } as unknown as CommandHost;
    registerCommands({ add: (definition) => commands.set(definition.name, definition) } as never, host);
    expect(commands.has("fix-myself")).toBe(true);
    await commands.get("fix-myself")!.execute({ sessionID: "s1", prompt: "T-4" });
    expect(created).toHaveLength(1);
    expect(created[0]?.title).toBe("Verify your fix to T-4");
    expect(spoken).toEqual(["Waiting for your answer on the verify card for T-4. Nothing has been committed yet."]);
  });
});
