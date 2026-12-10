import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { listProjectFiles } from "../src/server/project-files.js";

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ef-files-"));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

describe("listProjectFiles", () => {
  it("lists plan files before their subfolders, and nothing else from the project", () => {
    for (const file of [".ef-harness/plans/docs/api.md", ".ef-harness/plans/master-plan.md", "src/app.ts"]) {
      fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
      fs.writeFileSync(path.join(folder, file), "x");
    }
    expect(listProjectFiles(folder)).toEqual([".ef-harness/plans/master-plan.md", ".ef-harness/plans/docs/api.md"]);
  });
});
