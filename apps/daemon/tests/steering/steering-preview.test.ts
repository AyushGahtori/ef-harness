// covers: AREA-STEER — steering preview shows the change before it is applied
import { describe, expect, it } from "vitest";
import { SteeringHandler, type SteeringPreviewTask } from "../../src/steering/steering-handler.js";

/**
 * `chat.preview` (MUST 4): what a steering message would hold, and what would keep running, computed without applying it.
 * The preview runs the router's own fast path and the heuristic classifier that the apply path uses, so the two agree.
 * The handler is built without its options: the preview reads only the task list it is given.
 */

const TASKS: readonly SteeringPreviewTask[] = [
  { taskId: "task-auth", featureId: "login", title: "Authentication flow" },
  { taskId: "task-billing", featureId: "billing", title: "Billing invoices" },
];

const handler = new SteeringHandler({} as never);

describe("steering preview", () => {
  it("a change to a named task holds only that task, and names the feature that owns it", () => {
    const preview = handler.previewSteering(TASKS, "Change authentication flow to use magic links");
    expect(preview.intents).toEqual([{ text: "Change authentication flow to use magic links", intent: "change" }]);
    expect(preview.affectedTasks).toEqual([{ taskId: "task-auth", featureId: "login" }]);
    expect(preview.unaffectedTasks).toEqual(["task-billing"]);
    expect(preview.control).toBeNull();
  });

  it("a remove (undo) holds the task of the feature it names", () => {
    const preview = handler.previewSteering(TASKS, "Undo the billing feature");
    expect(preview.affectedTasks).toEqual([{ taskId: "task-billing", featureId: "billing" }]);
    expect(preview.unaffectedTasks).toEqual(["task-auth"]);
  });

  it("a question holds nothing: every task keeps running", () => {
    const preview = handler.previewSteering(TASKS, "What is the current build status?");
    expect(preview.affectedTasks).toEqual([]);
    expect(preview.unaffectedTasks).toEqual(["task-auth", "task-billing"]);
  });

  it("an addition holds nothing: the new feature joins the queue without disturbing running tasks", () => {
    const preview = handler.previewSteering(TASKS, "Add new feature export CSV reports");
    expect(preview.affectedTasks).toEqual([]);
    expect(preview.unaffectedTasks).toEqual(["task-auth", "task-billing"]);
  });

  it("a change that names no task holds nothing, as the apply path reports no match", () => {
    const preview = handler.previewSteering(TASKS, "Change the colour of the footer");
    expect(preview.affectedTasks).toEqual([]);
    expect(preview.unaffectedTasks).toEqual(["task-auth", "task-billing"]);
  });

  it("a pinned target is held even when the message does not name it", () => {
    const preview = handler.previewSteering(TASKS, "Change the copy on the screen", "task-billing");
    expect(preview.affectedTasks).toEqual([{ taskId: "task-billing", featureId: "billing" }]);
    expect(preview.unaffectedTasks).toEqual(["task-auth"]);
  });

  it("'pause build' is a whole-build pause from the router's fast path: nothing is listed as keeping running", () => {
    const preview = handler.previewSteering(TASKS, "pause build");
    expect(preview.control).toBe("pause");
    expect(preview.affectedTasks).toEqual([]);
    expect(preview.unaffectedTasks).toEqual([]);
  });

  it("'stop' is a whole-build stop from the router's fast path", () => {
    const preview = handler.previewSteering(TASKS, "stop");
    expect(preview.control).toBe("stop");
    expect(preview.unaffectedTasks).toEqual([]);
  });

  it("a preview on an empty catalog holds and keeps nothing", () => {
    const preview = handler.previewSteering([], "Change authentication flow");
    expect(preview.affectedTasks).toEqual([]);
    expect(preview.unaffectedTasks).toEqual([]);
  });
});
