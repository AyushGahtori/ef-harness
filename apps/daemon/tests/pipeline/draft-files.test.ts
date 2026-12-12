// covers: AREA-PIPELINE — live draft files written as each stage produces its data
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DraftFiles } from "../../src/pipeline/draft-files.js";

const dirs: string[] = [];
function workspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-draft-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const read = (root: string, relative: string): string => fs.readFileSync(path.join(root, ".ef-harness", "draft", relative), "utf8");

describe("draft files", () => {
  it("writes the spec as three files, grouped, one line per item", () => {
    const root = workspace();
    new DraftFiles(root).specification({
      requirements: [
        { id: "r1", text: "t1", earsText: "The system shall log in", featureId: "F-Auth" },
        { id: "r2", text: "t2", featureId: "F-Auth" },
      ],
      cells: [{ cellId: "c1", matrixId: "M01", title: "M01 role", earsText: null, disposition: "filled" }],
      rules: [{ id: "x", matrixId: "M01", text: "ALL allow" }],
    });
    expect(read(root, "spec/requirements.md")).toContain("## F-Auth (2)");
    expect(read(root, "spec/requirements.md")).toContain("`r1` The system shall log in");
    expect(read(root, "spec/cells.md")).toContain("M01 role [filled]");
    expect(read(root, "spec/rules.md")).toContain("ALL allow");
    expect(read(root, "README.md")).toContain("Draft files");
  });

  it("writes only active architecture nodes and every edge", () => {
    const root = workspace();
    new DraftFiles(root).architecture({
      nodes: [
        { id: "n1", kind: "decision", title: "stack", text: "Next.js", status: "active" },
        { id: "n2", kind: "decision", title: "old", text: "x", status: "retired" },
      ],
      edges: [{ src: "F-Auth", type: "depends_on", dst: "F-Core" }],
    });
    expect(read(root, "architecture/nodes.md")).toContain("**stack**");
    expect(read(root, "architecture/nodes.md")).not.toContain("old");
    expect(read(root, "architecture/edges.md")).toContain("`F-Auth` → `F-Core`");
  });

  it("writes a feature and a task page, and does not rewrite an unchanged file", () => {
    const root = workspace();
    const drafts = new DraftFiles(root);
    drafts.feature({
      featureId: "F-Auth",
      tasks: [{ id: "auth-login", goal: "Log a user in", level: "Junior", files: ["src/a.ts"], dependsOn: [] }],
      integration: { id: "auth-integration", goal: "Wire auth", files: [], dependsOn: ["auth-login"] },
    });
    expect(read(root, "features/F-Auth.md")).toContain("(2 tasks)");
    const detail = {
      scope_steps: [{ title: "Add route", file: "src/a.ts", detail: "Create the handler" }],
      edge_cases: [{ case: "bad token", handling: "401" }],
      invariants: [{ name: "Session", rule: "short lived", source_id: "rule:1" }],
      exports: [{ name: "login", kind: "function", signature: "login(): void" }],
      handoff_to: [],
      acceptance: "GET /login returns 200",
    };
    drafts.task({ id: "auth-login", title: "Log a user in", featureId: "F-Auth" }, detail);
    const page = path.join(root, ".ef-harness", "draft", "tasks", "F-Auth", "auth-login.md");
    expect(fs.readFileSync(page, "utf8")).toContain("## Acceptance");
    const before = fs.statSync(page).mtimeMs;
    drafts.task({ id: "auth-login", title: "Log a user in", featureId: "F-Auth" }, detail);
    expect(fs.statSync(page).mtimeMs).toBe(before);
  });

  it("removes every draft on clear, and never throws when the folder cannot be written", () => {
    const root = workspace();
    const drafts = new DraftFiles(root);
    drafts.specification({ requirements: [], cells: [], rules: [] });
    drafts.clear();
    expect(fs.existsSync(path.join(root, ".ef-harness", "draft"))).toBe(false);
    // A file where the folder should be: every write fails, none throws.
    const blocked = workspace();
    fs.mkdirSync(path.join(blocked, ".ef-harness"));
    fs.writeFileSync(path.join(blocked, ".ef-harness", "draft"), "x");
    expect(() => new DraftFiles(blocked).specification({ requirements: [], cells: [], rules: [] })).not.toThrow();
  });
});
