// covers: AREA-EXEC — what a build or a running app writes never counts as a task's work
import { expect, it } from "vitest";
import { ignoreFileFor } from "../../src/execution/project-setup.js";

it("gives a new app the whole list and leaves a person's own file as it is", () => {
  const full = ignoreFileFor("")!;
  for (const line of ["node_modules/", "dist/", ".env", "*.sqlite-*"]) expect(full.split("\n")).toContain(line);
  expect(ignoreFileFor("node_modules/\n")).toBe(full);
  expect(ignoreFileFor(full)).toBeNull();
  expect(ignoreFileFor("mine.txt\n")).toBe("mine.txt\nnode_modules/\n");
  expect(ignoreFileFor("mine.txt\n/node_modules\n")).toBeNull();
});
