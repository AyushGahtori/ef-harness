// A daemon that a file leaves running keeps its project database open in the worker's registry. The kit closes those
// before the next file, so the next file can open the same project id. This test leaves one open on purpose.
import { expect, it } from "vitest";
import { closeOpenProjectStateDbs, openProjectStateDb } from "../../db/src/index.js";
import { tempDir } from "../src/index.js";

it("closes a project database that an earlier run left open, so the same project id can open again", () => {
  const rootDir = tempDir("leftover-db");
  const first = openProjectStateDb({ projectId: "leftover-m1", rootDir });
  expect(first.isClosed()).toBe(false);

  const closed = closeOpenProjectStateDbs();
  expect(closed).toBeGreaterThanOrEqual(1);
  expect(first.isClosed()).toBe(true);

  const second = openProjectStateDb({ projectId: "leftover-m1", rootDir });
  expect(second).not.toBe(first);
  second.close();
});

it("returns zero when nothing is open", () => {
  expect(closeOpenProjectStateDbs()).toBe(0);
});
