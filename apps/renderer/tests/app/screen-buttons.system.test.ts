// covers: B9, B10, B14, M2, S5, P5 — each button's own request, sent to a real daemon, and the reply read back by the screen
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { uniquePipe } from "@ef-harness/test-kit";
import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarnessDaemon, type HarnessDaemon } from "../../../daemon/src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../../daemon/src/bootstrap/session-token.js";
import { BuildCoordinator } from "../../../daemon/src/execution/build-coordinator.js";
import { PipeClient, RpcError } from "../../../daemon/tests/bootstrap/pipe-client.js";
import { tempProfile } from "../../../daemon/tests/bootstrap/support.js";
import { seedMultiFeatureProject } from "../../../daemon/tests/execution/execution-test-helpers.js";
import { FORWARDED_RPC_METHODS, isProjectScopedMethod } from "../../src/app/live-port.js";
import { BuildWaitingCard } from "../../src/dashboard/BuildWaitingCard.js";
import { DiagnosticsPanel } from "../../src/dashboard/DiagnosticsPanel.js";
import { QuickFixCard } from "../../src/dashboard/QuickFixCard.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import type { DashboardCommand } from "../../src/shell/commands.js";
import { control } from "../../src/shell/controls.js";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { createConnectedShell } from "../../src/shell/shell.js";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

const cleanup: string[] = [];
let running: { daemon: HarnessDaemon; client: PipeClient } | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await running?.client.close();
  await running?.daemon.shutdown("test");
  running = null;
  closeOpenProjectStateDbs();
  for (const dir of cleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {
      // A file Windows still holds is left in the temp folder.
    }
  }
});

interface Sent {
  readonly id: number;
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly op_id?: string;
}

/** A real daemon on the person's own folder, and the screen's shell pointed at that project. */
async function screen() {
  const profileDir = tempProfile("ef-btn-prof-");
  const folder = tempProfile("ef-btn-ws-");
  cleanup.push(profileDir, folder);
  const git = (...args: string[]) =>
    spawnSync("git", ["-C", folder, "-c", "user.name=Me", "-c", "user.email=me@example.invalid", ...args], { encoding: "utf8", windowsHide: true }).stdout.trim();
  fs.writeFileSync(path.join(folder, "button.js"), 'export const label = "Save";\n');
  git("init", "-b", "main");
  git("add", "-A");
  git("commit", "-m", "mine");
  const pipePath = uniquePipe("ef-btn");
  const daemon = createHarnessDaemon({
    profileDir,
    pipePath,
    daemonVersion: "0.0.0",
    sandboxTier: "B",
    idleMs: 0,
    handshakeMs: 2_000,
    simTask: false,
    simStepMs: 0,
    diffNote: "unused",
    largeDiffBytes: 0,
  });
  await daemon.start();
  const client = await PipeClient.connect(pipePath, readSessionToken(path.join(profileDir, "session.token")));
  running = { daemon, client };
  await client.request("project.create", { workspaceDir: folder, title: "Mine", inPlace: true });
  const runtime = (daemon as unknown as { projectRuntime: { activeProject(): Parameters<typeof seedMultiFeatureProject>[0] extends never ? never : { projectId: string; stateDb: Parameters<typeof seedMultiFeatureProject>[0] } } }).projectRuntime.activeProject();
  const projectInfo = { projectId: runtime.projectId, workItemId: "w1", workspaceDir: folder, title: "Mine", phase: "building", stateDbPath: "x", turnCount: 0, hasActiveCard: false } as const;
  const { shell, client: port } = createConnectedShell({ snapshot: createDaemonSnapshot({ projectInfo }) });
  const requests = () => port.sent.filter((message) => "method" in message && "id" in message) as unknown as Sent[];
  const view = () => shell.daemon.store.view();

  /** Presses a button and carries what the screen sent to the daemon and back, follow-up reads included. */
  const press = async (command: DashboardCommand) => {
    let next = requests().length;
    shell.activate(command);
    const replies: { method: string; params: Record<string, unknown>; body: Record<string, unknown> }[] = [];
    for (;;) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const sent = requests()[next];
      if (!sent) break;
      next += 1;
      // The page's path to the daemon forwards it and names the project.
      expect(FORWARDED_RPC_METHODS.has(sent.method), sent.method).toBe(true);
      const params = isProjectScopedMethod(sent.method) && typeof sent.params.projectId !== "string" ? { ...sent.params, projectId: runtime.projectId } : sent.params;
      let body: unknown;
      try {
        body = sent.op_id ? await client.requestEnvelope(sent.method, params, sent.op_id) : await client.request(sent.method, params);
      } catch (error) {
        if (!(error instanceof RpcError)) throw error;
        body = { code: error.code, message: error.message };
      }
      shell.noteActionReply(sent.id, body);
      shell.notePlanRpcResult(sent.method, body);
      replies.push({ method: sent.method, params, body: body as Record<string, unknown> });
    }
    const action = view().actions?.[command];
    return { replies, first: replies[0]!.body, status: action?.status, message: action?.message ?? "" };
  };
  const draw = (component: FunctionComponent<never>, extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(component, { view: view(), onCommand: () => {}, now: 0, ...extra } as never));
  return { daemon, runtime, folder, git, press, draw, view };
}

describe("the small fix card against the daemon", () => {
  it("shows a waiting change, keeps it, undoes it, and throws one away", async () => {
    const { runtime, folder, git, press, draw } = await screen();
    expect((await press(control("quick.state"))).first).toEqual({ waiting: null, kept: null });
    const propose = (word: string) => {
      const base = git("rev-parse", "HEAD");
      git("checkout", "-b", `quick-${word}`);
      fs.writeFileSync(path.join(folder, "button.js"), `export const label = "${word}";\n`);
      git("commit", "-am", word);
      const sha = git("rev-parse", "HEAD");
      git("checkout", "main");
      runtime.stateDb.setMeta("quick_change_pending", JSON.stringify({ sha, base, branch: `quick-${word}`, title: `call it ${word}`, onBuild: false, onto: "main" }));
    };

    propose("Keep");
    await press(control("quick.state"));
    expect(draw(QuickFixCard as never)).toContain("Yes, keep it");
    expect(draw(QuickFixCard as never)).toContain("button.js");
    expect((await press(control("quick.answer", { answer: "yes" }))).status).toBe("done");
    expect(draw(QuickFixCard as never)).toContain("Last small fix kept: call it Keep");

    const undone = await press(control("quick.undo"));
    expect(undone.status, undone.message).toBe("done");
    expect(draw(QuickFixCard as never)).toBe("");

    propose("Toss");
    await press(control("quick.state"));
    const thrown = await press(control("quick.answer", { answer: "no" }));
    expect(thrown.status, thrown.message).toBe("done");
    expect(draw(QuickFixCard as never)).toBe("");
    expect(fs.readFileSync(path.join(folder, "button.js"), "utf8")).toContain("Save");
  });
});

describe("the paused build card against the daemon", () => {
  it("lists what waits, asks for a model, leaves a task out, raises the cap", async () => {
    const { runtime, press, draw } = await screen();
    seedMultiFeatureProject(runtime.stateDb, [
      { featureId: "feat-a", taskId: "task-a", title: "Add alpha", writeScope: ["a.ts"], check: { checkId: "c-a", entryPoint: "a.ts", exportName: "a", input: "x", expected: "x" } },
      { featureId: "feat-b", taskId: "task-b", title: "Add beta", writeScope: ["b.ts"], check: { checkId: "c-b", entryPoint: "b.ts", exportName: "b", input: "x", expected: "x" } },
    ]);
    const spy = vi.spyOn(BuildCoordinator.prototype, "loadWaveTasks");
    await press(control("build.waiting"));
    // What a build that stopped on a refusal and a rate limit leaves in memory.
    const coordinator = spy.mock.contexts.at(-1) as unknown as BuildCoordinator;
    coordinator.heldNotes.set("task-a", { reason: "refusal", message: "The model would not do it." });
    coordinator.modelNote = "Requests are limited.";
    coordinator.retryAt = Date.now() + 600_000;
    await press(control("build.waiting"));
    const card = draw(BuildWaitingCard as never, { now: Date.now() });
    for (const words of ["Requests are limited.", "accepts requests again", "Add alpha", "The model would not do it.", "Try a stronger model"]) expect(card).toContain(words);

    const asked = await press(control("build.retryTask", { taskId: "task-a" }));
    expect(asked.first).toMatchObject({ applied: false, needsModel: true });
    expect(asked.message).toContain("No stronger model");
    expect(draw(BuildWaitingCard as never)).toContain("Which model should try?");

    const retried = await press(control("build.retryTask", { taskId: "task-a", model: "big-coder" }));
    expect(retried.first).toMatchObject({ applied: true, model: "big-coder", resumed: false });
    expect(retried.status, retried.message).toBe("done");

    const preview = await press(control("build.leaveOutTask", { taskId: "task-b", preview: true }));
    expect(preview.first).toMatchObject({ applied: false, leftOut: [{ taskId: "task-b", title: "Add beta" }] });
    const left = await press(control("build.leaveOutTask", { taskId: "task-b" }));
    expect(left.status, left.message).toBe("done");
    expect(left.replies.map((reply) => reply.method)).toContain("build.waiting");
    expect(draw(BuildWaitingCard as never)).toContain("Left out: Add beta.");

    const raised = await press(control("budget.raiseAndResume", { capMicroUsd: 7_000_000 }));
    expect(raised.first).toMatchObject({ capMicroUsd: 7_000_000, resumed: false });
    // The cap is saved whether or not the build could start, so the card is read again.
    expect(raised.replies.map((reply) => reply.method)).toEqual(expect.arrayContaining(["build.waiting", "budget.status"]));
  });
});

describe("the support file against the daemon", () => {
  it("previews, then saves exactly that, and reads the checks and the log", async () => {
    const { press, draw, view } = await screen();
    const panel = () => draw(DiagnosticsPanel as never, { projectCount: 1, activity: new ActivityStore() });
    expect((await press("diagnostics:check")).status).toBe("done");
    expect((await press("diagnostics:log:info:")).status).toBe("done");
    const preview = await press("diagnostics:preview");
    expect(preview.status, preview.message).toBe("done");
    expect(panel()).toContain("Save diagnostics bundle");
    const saved = await press("diagnostics:export");
    expect(saved.status, saved.message).toBe("done");
    expect(fs.existsSync(view().diagnostics?.bundlePath ?? "")).toBe(true);
  });
});

describe("the planning buttons against the daemon", () => {
  it("are all accepted with the parameters the screen sends", async () => {
    const { press } = await screen();
    expect((await press(control("plan.acceptWarnings"))).message).toBe("Planning is not stopped.");
    expect((await press(control("plan.leaveOutFeature", { featureId: "nope" }))).message).toContain('There is no feature "nope"');
    for (const params of [{}, { always: true }]) {
      const changed = await press(control("plan.changeModel", params));
      expect(changed.message).toContain("No other model is set up");
    }
    const network = await press("sandbox-opt-in");
    expect(network.replies[0]!.params).toMatchObject({ allowNetwork: true });
    expect(network.first).toMatchObject({ ok: true, unsandboxedOptIn: true });
    expect(network.status, network.message).toBe("done");
    const retry = await press("plan-retry");
    // Whether planning can run here or not, the call itself must be accepted.
    expect(retry.first).not.toHaveProperty("code");
  });
});
