// covers: a feature waits for the feature it builds on, also when the plan names no link between their tasks
import { expect, it } from "vitest";
import { linkFeatures } from "../../src/execution/feature-order.js";

const task = (taskId: string, featureId: string, ...dependsOn: string[]) => ({ taskId, featureId, dependsOn });
const STORAGE = [task("lock", "F-Storage"), task("open", "F-Storage", "lock"), task("storage-all", "F-Storage", "lock", "open")];
const needs = (tasks: ReturnType<typeof linkFeatures>, id: string) => tasks.find((row) => row.taskId === id)!.dependsOn;

it("makes the tasks wait for the last task of the feature below", () => {
  const linked = linkFeatures([...STORAGE, task("title", "F-Tasks"), task("repo", "F-Tasks", "title")], new Map([["F-Tasks", ["F-Storage"]]]));
  expect(needs(linked, "repo")).toEqual(["title", "storage-all"]);
  expect(needs(linked, "title")).toEqual(["storage-all"]);
  expect(needs(linked, "lock")).toEqual([]);
});

it("keeps the links the plan made itself", () => {
  const linked = linkFeatures([...STORAGE, task("title", "F-Tasks"), task("repo", "F-Tasks", "open")], new Map([["F-Tasks", ["F-Storage"]]]));
  expect(needs(linked, "title")).toEqual([]);
  expect(needs(linked, "repo")).toEqual(["open"]);
});

it("never closes a circle and skips features that have no tasks", () => {
  const linked = linkFeatures([task("a", "A"), task("b", "B", "a")], new Map([["A", ["B", "gone"]], ["B", ["A"]]]));
  expect(needs(linked, "a")).toEqual([]);
  expect(needs(linkFeatures([task("a", "A"), task("b", "B")], new Map([["A", ["B"]], ["B", ["A"]]])), "b")).toEqual([]);
});
