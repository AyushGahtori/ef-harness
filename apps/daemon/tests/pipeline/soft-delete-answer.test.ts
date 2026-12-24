// covers: "no soft delete" is not read as soft delete
import { expect, it } from "vitest";
import { saysSoftDelete } from "../../src/pipeline/spec-expansion-project-graph.js";

it.each(["soft_delete", "Hide it, so it can be restored", "Deleted items are restorable"])("reads %j as soft delete", (answer) => {
  expect(saysSoftDelete(answer)).toBe(true);
});

it.each(["No soft delete", "Deleted items are not restorable", "Gone for good, it cannot be restored", "hard_delete"])("reads %j as gone for good", (answer) => {
  expect(saysSoftDelete(answer)).toBe(false);
});
