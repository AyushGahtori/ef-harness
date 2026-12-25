// covers: AREA-STEER — a change typed while the build waits says so, and /status says how far the build is
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs, openProjectStateDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { describeActivity } from "@ef-harness/shared-contracts";
import { SteeringHandler } from "../../src/steering/steering-handler.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";

afterEach(() => closeOpenProjectStateDbs());

function project(phase: string, build: { readonly isPaused?: boolean; readonly message?: string } = {}) {
  const root = tempDir("paused-build");
  const db = openProjectStateDb({ rootDir: root, projectId: "p" });
  const run = (sql: string, params: readonly (string | number)[] = []) => db.writer.prepare(sql).run(params);
  run("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('c', 1, 'chat', 'steering', 1, 's')");
  for (const [id, title, state] of [["task-add", "Add a task", "ACCEPTED"], ["task-save", "Save button", "CODING"], ["task-list", "Task list", "READY"]] as const) {
    run("INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev) VALUES (?, 'task', 1, 'h', ?, ?, '{}', 'active', 'c', 1, 1)", [id, title, title]);
    run("INSERT INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev) VALUES (?, ?, ?, 'L1', 1, 0, 1)", [id, `F-${id}`, state]);
  }
  const calls = { paused: 0, started: 0 };
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const runtime = { projectId: "p", stateDb: db, stateDbPath: db.databasePath, workspaceDir: root, phase } as unknown as ActiveProjectRuntime;
  const handler = new SteeringHandler({
    projectRuntime: { beginChatTurn: () => ({ assistant: { id: "turn" } }), completeAssistantTurn: () => undefined } as never,
    modelGateway: { spentMicroUsd: () => 0, adapterForRole: () => ({ completeJson: async () => Promise.reject(new Error("no model")) }) } as never,
    buildCoordinator: {
      isPaused: build.isPaused ?? false,
      latestRunResult: build.message === undefined ? null : { message: build.message },
      pauseAll: async () => void (calls.paused += 1),
      startBuild: async () => void (calls.started += 1),
      resumeBuild: async () => {
        calls.started += 1;
        return { status: "completed" };
      },
    } as never,
    onEvents: (batch) => events.push(...(batch as typeof events)),
  });
  const say = async (text: string) => {
    const result = await handler.handleChatMessage(runtime, text);
    const routed = events.filter((event) => event.type === "steering.routed").at(-1)!;
    const line = describeActivity(routed.type, routed.payload);
    return { reply: result.reply, line: JSON.stringify(line) };
  };
  return { say, handler, runtime, calls };
}

describe("a change typed while the build waits", () => {
  it("says the build is paused and how to go on, and starts nothing by itself", async () => {
    const paused = project("paused");
    const sent = await paused.say("change the save button text to Store");
    expect(sent.reply).toContain("The build is paused, so this waits. Say /resume to go on.");
    expect(sent.line).toContain("saved. The build is not running");
    expect(sent.line).not.toContain("passed to the build");
    expect(paused.calls.started).toBe(0);
  });

  it("gives the reason when the build needs the person first", async () => {
    const capped = project("paused", { message: "Build paused: spending cap reached ($2.00 of $2.00 used). Raise the cap, then resume." });
    const sent = await capped.say("add a dark theme");
    expect(sent.reply).toContain("Raise the cap, then resume.");
    expect(sent.reply).not.toContain("The running work is not held.");
    expect(capped.calls.started).toBe(0);
  });

  it("adds a pause button without pausing anything, and keeps the usual words while the build runs", async () => {
    const running = project("building");
    const sent = await running.say("add a pause button");
    expect(running.calls.paused).toBe(0);
    expect(sent.line).toContain("passed to the build");
    expect(sent.reply).not.toContain("/resume");
  });

  it("says nothing about resuming after a question", async () => {
    expect((await project("paused").say("thanks, that looks good")).reply).not.toContain("this waits");
  });
});

describe("/resume after the person stopped the build", () => {
  it("runs what is left even when every task is already in, as when it was stopped at the final check", async () => {
    const stopped = project("stopped");
    stopped.runtime.stateDb.writer.prepare("UPDATE task_runtime SET state = 'ACCEPTED'").run();
    const result = await stopped.handler.resumeBuild(stopped.runtime, { action: "Resume" } as never);
    expect(stopped.calls.started).toBe(1);
    expect(result.resumedBuildStatus).not.toBeNull();
  });
});

describe("/status during a build", () => {
  it("says what is done, what is being worked on and what waits", () => {
    const { handler, runtime } = project("building");
    const line = handler.steeringSnapshotSection(runtime).statusLine;
    expect(line).toContain("The build is running. 1 task is done, 1 is being worked on, 1 is waiting its turn.");
    expect(line).toContain('Now: "Save button".');
  });
});
