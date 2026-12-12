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

describe("draft files with retry, resume and cache", () => {
  const feature = (ids: string[]) => ({
    featureId: "F-Auth",
    tasks: ids.map((id) => ({ id, goal: `Goal ${id}`, files: [], dependsOn: [] })),
    integration: { id: "auth-integration", goal: "Wire", files: [], dependsOn: [] },
  });
  const detail = { scope_steps: [], edge_cases: [], invariants: [], exports: [], handoff_to: [], acceptance: "ok" };
  const page = (root: string, id: string) => path.join(root, ".ef-harness", "draft", "tasks", "F-Auth", `${id}.md`);

  it("writes a file again when the person deleted it while the daemon kept running", () => {
    const root = workspace();
    const drafts = new DraftFiles(root);
    drafts.task({ id: "t1", title: "T1", featureId: "F-Auth" }, detail);
    fs.rmSync(page(root, "t1"));
    drafts.task({ id: "t1", title: "T1", featureId: "F-Auth" }, detail);
    expect(fs.existsSync(page(root, "t1"))).toBe(true);
  });

  it("a re-planned feature removes the pages of tasks it no longer has and keeps the ones it still has", () => {
    const root = workspace();
    const drafts = new DraftFiles(root);
    for (const id of ["old-a", "keep-b"]) drafts.task({ id, title: id, featureId: "F-Auth" }, detail);
    drafts.feature(feature(["keep-b", "new-c"]));
    expect(fs.existsSync(page(root, "old-a"))).toBe(false);
    expect(fs.existsSync(page(root, "keep-b"))).toBe(true);
  });

  it("a new daemon over old drafts rewrites what changed and leaves the rest", () => {
    const root = workspace();
    new DraftFiles(root).task({ id: "t1", title: "T1", featureId: "F-Auth" }, detail);
    const before = fs.readFileSync(page(root, "t1"), "utf8");
    const restarted = new DraftFiles(root);
    restarted.task({ id: "t1", title: "T1", featureId: "F-Auth" }, { ...detail, acceptance: "changed" });
    expect(fs.readFileSync(page(root, "t1"), "utf8")).not.toBe(before);
    expect(fs.readFileSync(page(root, "t1"), "utf8")).toContain("changed");
  });

  it("reset from architecture keeps the spec; reset from spec removes everything", () => {
    const root = workspace();
    const drafts = new DraftFiles(root);
    drafts.specification({ requirements: [], cells: [], rules: [] });
    drafts.architecture({ nodes: [], edges: [] });
    drafts.feature(feature(["t1"]));
    drafts.task({ id: "t1", title: "T1", featureId: "F-Auth" }, detail);
    drafts.reset("architecture");
    expect(fs.existsSync(path.join(root, ".ef-harness", "draft", "spec", "requirements.md"))).toBe(true);
    expect(fs.existsSync(path.join(root, ".ef-harness", "draft", "architecture"))).toBe(false);
    expect(fs.existsSync(path.join(root, ".ef-harness", "draft", "tasks"))).toBe(false);
    // After a reset the same content is written again, not skipped as "already written".
    drafts.architecture({ nodes: [], edges: [] });
    expect(fs.existsSync(path.join(root, ".ef-harness", "draft", "architecture", "nodes.md"))).toBe(true);
    drafts.reset("spec");
    expect(fs.existsSync(path.join(root, ".ef-harness", "draft", "spec"))).toBe(false);
  });
});
