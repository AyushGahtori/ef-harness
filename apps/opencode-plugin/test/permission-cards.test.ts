import { describe, expect, it } from "vitest";
import { PermissionCardStore, PermissionCardWatcher, isStaleAnswer } from "../src/server/permission-cards.js";
import { permissionAnswerInput, permissionCardRow, readPermissionCards } from "../src/gui/permission-cards.js";

const requested = (requestId: string, taskId = "task-1") => ({
  type: "build.permission_requested",
  payload: { attemptId: "attempt-1", taskId, requestId, tool: "shell", detail: "rm -rf ./dist", requestedAt: 1 },
});

describe("permission cards: the set follows the build's events", () => {
  it("adds a card when an ask is raised and removes it when the daemon records the decision", () => {
    const store = new PermissionCardStore();
    expect(store.apply(requested("call-1"))).toBe(true);
    expect(store.list().map((card) => card.requestId)).toEqual(["call-1"]);
    expect(store.apply({ type: "build.permission_decided", payload: { requestId: "call-1", decision: "allow" } })).toBe(true);
    expect(store.list()).toEqual([]);
  });

  it("removes the cards of a task that ended (failed, accepted or blocked) so no stale Allow button stays", () => {
    for (const type of ["build.task_failed", "build.task_accepted", "build.task_blocked"]) {
      const store = new PermissionCardStore();
      store.apply(requested("call-1", "task-1"));
      store.apply(requested("call-2", "task-2"));
      expect(store.apply({ type, payload: { taskId: "task-1" } })).toBe(true);
      expect(store.list().map((card) => card.requestId)).toEqual(["call-2"]);
    }
  });

  it("clears every card when the build pauses or stops", () => {
    const store = new PermissionCardStore();
    store.apply(requested("call-1"));
    store.apply(requested("call-2", "task-2"));
    expect(store.apply({ type: "build.paused", payload: {} })).toBe(true);
    expect(store.list()).toEqual([]);
    expect(store.apply({ type: "build.stopped", payload: {} })).toBe(false);
  });

  it("forgets a card the daemon refused as stale, and ignores unrelated events", () => {
    const store = new PermissionCardStore();
    store.apply(requested("call-1"));
    expect(store.forget("call-1")).toBe(true);
    expect(store.forget("call-1")).toBe(false);
    expect(store.apply({ type: "build.progress", payload: {} })).toBe(false);
  });

  it("ignores a request with no id", () => {
    expect(new PermissionCardStore().apply({ type: "build.permission_requested", payload: {} })).toBe(false);
  });

  it("recognises the daemon's stale-answer errors", () => {
    expect(isStaleAnswer("no live permission relay for attempt attempt-1")).toBe(true);
    expect(isStaleAnswer("no pending permission request call-1")).toBe(true);
    expect(isStaleAnswer("network down")).toBe(false);
  });
});

describe("permission cards: the GUI view model", () => {
  it("renders the tool, the command, and Allow once / Deny buttons", () => {
    const [card] = readPermissionCards({ cards: [{ attemptId: "attempt-1", taskId: "task-1", requestId: "call-1", tool: "shell", detail: "rm -rf ./dist" }] });
    expect(permissionCardRow(card!)).toEqual({
      requestId: "call-1",
      title: "The build wants to run shell",
      command: "rm -rf ./dist",
      buttons: [
        { decision: "allow", label: "Allow once" },
        { decision: "deny", label: "Deny" },
      ],
    });
  });

  it("shows a placeholder when the command was not sent", () => {
    const [card] = readPermissionCards({ cards: [{ attemptId: "attempt-1", requestId: "call-1", tool: "shell" }] });
    expect(permissionCardRow(card!).command).toBe("(the command was not shown)");
  });

  it("sends the click as a build.permissionAnswer payload for the clicked decision", () => {
    const [card] = readPermissionCards({ cards: [{ attemptId: "attempt-1", requestId: "call-1", tool: "shell", detail: "git push" }] });
    expect(permissionAnswerInput(card!, "allow")).toEqual({ attemptId: "attempt-1", requestId: "call-1", decision: "allow" });
    expect(permissionAnswerInput(card!, "deny")).toEqual({ attemptId: "attempt-1", requestId: "call-1", decision: "deny" });
  });

  it("drops malformed cards rather than showing them", () => {
    expect(readPermissionCards({ cards: [{ requestId: "call-1" }, null, "x", { attemptId: "a", requestId: "b" }] }).map((c) => c.requestId)).toEqual([
      "b",
    ]);
    expect(readPermissionCards(undefined)).toEqual([]);
  });
});

describe("permission cards: the watcher follows the folder's event stream", () => {
  it("emits the set on each change for its own project only", () => {
    const handlers: Array<(event: unknown) => void> = [];
    const fakeClient = {
      on: (_name: string, handler: (event: unknown) => void) => handlers.push(handler),
      off: () => undefined,
    };
    const emitted: number[] = [];
    const watcher = new PermissionCardWatcher(fakeClient as never, {
      projectId: () => "project-a",
      emit: (cards) => emitted.push(cards.length),
    });
    watcher.start();
    const listener = handlers[0]!;
    listener({ ...requested("call-1"), projectId: "project-a" });
    listener({ ...requested("call-2"), projectId: "project-b" });
    listener({ type: "build.permission_decided", payload: { requestId: "call-1" }, projectId: "project-a" });
    expect(emitted).toEqual([1, 0]);
  });
});
