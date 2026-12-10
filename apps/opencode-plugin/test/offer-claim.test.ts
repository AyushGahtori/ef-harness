import { describe, expect, it } from "vitest";
import { ActionForms, type FormApi } from "../src/server/action-forms.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { offerStarterOnce } from "../src/server/offer-claim.js";
import { RESUME, answerWelcomeBack, offerWelcomeBack, readWelcomeBack } from "../src/server/welcome-back.js";

/**
 * Two windows on one project (MUST 6). The daemon keeps one claim per (kind, run) for the project in its state DB, so the
 * `DaemonForTwoWindows` double shares one claim table between the windows' clients, as the daemon does. Each window has its
 * own ActionForms, as each OpenCode window does. The daemon's own claim table is covered by
 * apps/daemon/tests/rpc/offer-claims.test.ts.
 */

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function DaemonForTwoWindows(options: { readonly claimFails?: boolean; readonly answers?: Record<string, unknown> } = {}) {
  const run = { id: "run-1" };
  const claims = new Set<string>();
  const calls: Call[] = [];
  const window = (): HarnessdClient =>
    ({
      call: async (method: string, params: Record<string, unknown> = {}) => {
        calls.push({ method, params });
        if (method === "offer.claim") {
          if (options.claimFails) throw new Error("claim down");
          const key = `${String(params.kind)}:${params.kind === "starter" ? "project" : run.id}`;
          if (claims.has(key)) return { claimed: false, key };
          claims.add(key);
          return { claimed: true, key };
        }
        const answer = options.answers?.[method] ?? {};
        if (answer instanceof Error) throw answer;
        return answer;
      },
    }) as unknown as HarnessdClient;
  return { run, claims, calls, window };
}

function windowForms() {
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
  const said: string[] = [];
  const say = async (_sessionID: string, text: string) => {
    said.push(text);
  };
  return { forms, created, said, say };
}

const VIEW = readWelcomeBack({
  showWelcome: true,
  blockedUntilResume: true,
  activeBuildWork: true,
  projectName: "Shop",
  lastActiveLabel: "yesterday",
  interruptedTaskIds: ["task-1"],
})!;

const noStory = async () => undefined;

describe("two windows on one project: the starter, the welcome-back and Resume happen once (MUST 6)", () => {
  it("the starter is offered by one window only", async () => {
    const daemon = DaemonForTwoWindows();
    const a = windowForms();
    const b = windowForms();
    const offeredA = await offerStarterOnce(daemon.window(), a.forms, "sA", noStory, a.say);
    const offeredB = await offerStarterOnce(daemon.window(), b.forms, "sB", noStory, b.say);
    expect([offeredA, offeredB]).toEqual([true, false]);
    expect(a.created.length + b.created.length).toBe(1);
  });

  it("the welcome-back is offered by one window only", async () => {
    const daemon = DaemonForTwoWindows();
    const a = windowForms();
    const b = windowForms();
    const idA = await offerWelcomeBack({ client: daemon.window(), forms: a.forms, say: a.say }, "sA", VIEW);
    const idB = await offerWelcomeBack({ client: daemon.window(), forms: b.forms, say: b.say }, "sB", VIEW);
    expect(idA).toBe("form-1");
    expect(idB).toBeUndefined();
    expect(a.created.length + b.created.length).toBe(1);
  });

  it("when both windows answer Resume, build.resume runs once and the second window says so", async () => {
    const daemon = DaemonForTwoWindows({ answers: { "build.resume": { resumedBuildStatus: "RUNNING" } } });
    const a = windowForms();
    const b = windowForms();
    const reply = { formID: "form-1", decision: RESUME, answer: { decision: RESUME } };
    await answerWelcomeBack({ client: daemon.window(), forms: a.forms, say: a.say }, "sA", VIEW, reply);
    await answerWelcomeBack({ client: daemon.window(), forms: b.forms, say: b.say }, "sB", VIEW, reply);
    expect(daemon.calls.filter((call) => call.method === "build.resume")).toHaveLength(1);
    expect(a.said).toEqual(["Build RUNNING."]);
    expect(b.said).toEqual(["Resume was already requested from another window of this project."]);
  });

  it("a new welcome-back run is offered again: the claims are per run, not per project", async () => {
    const daemon = DaemonForTwoWindows();
    const a = windowForms();
    const b = windowForms();
    expect(await offerWelcomeBack({ client: daemon.window(), forms: a.forms, say: a.say }, "sA", VIEW)).toBe("form-1");
    daemon.run.id = "run-2";
    expect(await offerWelcomeBack({ client: daemon.window(), forms: b.forms, say: b.say }, "sB", VIEW)).toBe("form-1");
  });

  it("two projects are separate: a claim in one does not block the other", async () => {
    const projectOne = DaemonForTwoWindows();
    const projectTwo = DaemonForTwoWindows();
    const a = windowForms();
    const b = windowForms();
    expect(await offerStarterOnce(projectOne.window(), a.forms, "sA", noStory, a.say)).toBe(true);
    expect(await offerStarterOnce(projectTwo.window(), b.forms, "sB", noStory, b.say)).toBe(true);
  });

  it("a failed claim still offers the starter and the welcome-back: a build left blocked with no form could never resume", async () => {
    const daemon = DaemonForTwoWindows({ claimFails: true });
    const a = windowForms();
    expect(await offerStarterOnce(daemon.window(), a.forms, "sA", noStory, a.say)).toBe(true);
    expect(await offerWelcomeBack({ client: daemon.window(), forms: a.forms, say: a.say }, "sA", VIEW)).toBeDefined();
    expect(a.created).toHaveLength(2);
  });

  it("a failed claim does not run Resume: the error propagates and build.resume is not called", async () => {
    const daemon = DaemonForTwoWindows({ claimFails: true });
    const a = windowForms();
    const reply = { formID: "form-1", decision: RESUME, answer: { decision: RESUME } };
    await expect(answerWelcomeBack({ client: daemon.window(), forms: a.forms, say: a.say }, "sA", VIEW, reply)).rejects.toThrow("claim down");
    expect(daemon.calls.filter((call) => call.method === "build.resume")).toHaveLength(0);
  });
});
