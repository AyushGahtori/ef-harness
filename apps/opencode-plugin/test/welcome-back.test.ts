import { describe, expect, it } from "vitest";
import { ActionForms, type FormApi } from "../src/server/action-forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import {
  INSPECT_FIRST,
  RESUME,
  offerWelcomeBack,
  readWelcomeBack,
  shouldOfferWelcomeBack,
  welcomeBackText,
  type WelcomeBackView,
} from "../src/server/welcome-back.js";

/**
 * The cold-open welcome-back (MUST 8, steering's `NoRunUntilResumeGate`). The harnessd client is a named double:
 * `FakeHarnessdClient` records every call and answers from a table, the same pattern as park-form.test.ts. The daemon's
 * own side (reconcileOnOpen, the gate, build.resume) is covered by apps/daemon/tests/steering.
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

const WAITING: WelcomeBackView = {
  showWelcome: true,
  blockedUntilResume: true,
  projectName: "kitchen-app",
  lastActiveLabel: "yesterday at 18:40",
  whereWeLeftOff: ["Plan approved, build paused at task 4"],
  whatChanged: ["A rebase moved main forward by 3 commits"],
  readyLines: ["One question is waiting for you"],
  interruptedTaskIds: ["task-4", "task-5"],
  activeBuildWork: true,
};

function setup(answers: Record<string, unknown | Error>, view: WelcomeBackView = WAITING) {
  const { client, calls } = FakeHarnessdClient(answers);
  const created: Array<Record<string, unknown>> = [];
  const says: Array<{ sessionID: string; text: string }> = [];
  const failures: Array<{ sessionID: string; text: string }> = [];
  const forms = new ActionForms(
    {
      create: async (input) => {
        created.push(input);
        return { id: `form-${String(created.length)}` };
      },
    } satisfies FormApi,
    () => undefined,
    async (sessionID, text) => {
      failures.push({ sessionID, text });
    },
  );
  const host = {
    client,
    forms,
    say: async (sessionID: string, text: string) => {
      says.push({ sessionID, text });
    },
  };
  return { host, view, calls, created, says, failures, forms };
}

function reply(decision: string) {
  return { type: "form.replied", formID: "form-1", answer: { decision } };
}

describe("readWelcomeBack and shouldOfferWelcomeBack", () => {
  it("reads the welcome section project.open returns, and reads nothing it cannot understand as a welcome", () => {
    expect(readWelcomeBack(null)).toBeNull();
    expect(readWelcomeBack({ showWelcome: "yes" })).toBeNull();
    const read = readWelcomeBack({ showWelcome: true, blockedUntilResume: true, interruptedTaskIds: ["t1", 7, ""] });
    expect(read?.interruptedTaskIds).toEqual(["t1"]);
    expect(read?.projectName).toBe("This project");
    expect(read?.lastActiveLabel).toBe("earlier");
  });

  it("offers the form only when the reconciled state is blocked until Resume", () => {
    expect(shouldOfferWelcomeBack(null)).toBe(false);
    expect(shouldOfferWelcomeBack({ ...WAITING, showWelcome: false })).toBe(false);
    expect(shouldOfferWelcomeBack({ ...WAITING, blockedUntilResume: false })).toBe(false);
    expect(shouldOfferWelcomeBack(WAITING)).toBe(true);
  });

  it("says in the form what happened while away and that nothing runs until Resume", () => {
    const text = welcomeBackText(WAITING);
    expect(text.title).toBe("Welcome back to kitchen-app");
    expect(text.description).toContain("While you were away: A rebase moved main forward by 3 commits.");
    expect(text.description).toContain("2 build task(s) stopped and will not restart until you resume.");
    expect(text.description).toContain("Nothing runs until you choose Resume.");
  });
});

describe("welcome-back form on cold open", () => {
  it("proves no task dispatches before Resume: opening the form makes no build call, only the window's offer claim", async () => {
    const { host, view, calls, created } = setup({});
    const formID = await offerWelcomeBack(host, "s1", view);
    expect(formID).toBe("form-1");
    expect(created).toHaveLength(1);
    expect(calls.map((call) => call.method)).toEqual(["offer.claim"]);
  });

  it("offers exactly Resume and Inspect changes first, defaulting to Resume, with the outcome named", async () => {
    const { host, view, created } = setup({});
    await offerWelcomeBack(host, "s1", view);
    const [decision] = created[0]?.fields as Array<{ options: Array<{ label: string }>; default: string }>;
    expect(decision?.options.map((option) => option.label)).toEqual([RESUME, INSPECT_FIRST]);
    expect(decision?.default).toBe(RESUME);
    expect(created[0]?.metadata).toEqual({ kind: "ef.welcome_back" });
  });

  it("Resume calls build.resume once with action Resume, and reports the status the daemon returns", async () => {
    const { host, view, calls, says, forms } = setup({ "build.resume": { resumedBuildStatus: "running", blockedUntilResume: false } });
    await offerWelcomeBack(host, "s1", view);
    await forms.onOpenCodeEvent(reply(RESUME));
    expect(calls.map((call) => call.method)).toEqual(["offer.claim", "offer.claim", "build.resume"]);
    expect(calls.at(-1)).toEqual({ method: "build.resume", params: { action: "Resume" } });
    expect(says.at(-1)?.text).toBe("Build running.");
  });

  it("a double click on Resume runs build.resume once, because the form reply is consumed before the action runs", async () => {
    const { host, view, calls, forms } = setup({ "build.resume": { resumedBuildStatus: "running" } });
    await offerWelcomeBack(host, "s1", view);
    await forms.onOpenCodeEvent(reply(RESUME));
    await forms.onOpenCodeEvent(reply(RESUME));
    expect(calls.filter((call) => call.method === "build.resume")).toHaveLength(1);
    expect(forms.pendingCount).toBe(0);
  });

  it("Inspect changes first runs nothing and says nothing has resumed", async () => {
    const { host, view, calls, says, forms } = setup({});
    await offerWelcomeBack(host, "s1", view);
    await forms.onOpenCodeEvent(reply(INSPECT_FIRST));
    expect(calls.map((call) => call.method)).toEqual(["offer.claim"]);
    expect(says.at(-1)?.text).toContain("Nothing has resumed.");
  });

  it("Resume with nothing waiting says so and calls nothing", async () => {
    const idle: WelcomeBackView = { ...WAITING, activeBuildWork: false, interruptedTaskIds: [] };
    const { host, calls, says, forms } = setup({}, idle);
    await offerWelcomeBack(host, "s1", idle);
    await forms.onOpenCodeEvent(reply(RESUME));
    expect(calls.map((call) => call.method)).toEqual(["offer.claim"]);
    expect(says.at(-1)?.text).toBe("Nothing was waiting to resume.");
  });

  it("a daemon failure on Resume reaches the session as a message the person can act on", async () => {
    const { host, view, failures, forms } = setup({ "build.resume": new Error("harnessd is busy") });
    await offerWelcomeBack(host, "s1", view);
    await forms.onOpenCodeEvent(reply(RESUME));
    expect(failures).toEqual([{ sessionID: "s1", text: "That did not go through: harnessd is busy" }]);
  });
});
