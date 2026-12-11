// covers: AREA-DAEMON — the final audit reads its checkout through async git: a real repo yields its tracked files, and a failed or missing git gives the same empty shapes the audit already handled
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  gitDiffForPaths,
  gitRevParse,
  readCheckoutSnapshot,
} from "../../src/execution/build-coordinator-final-audit.js";
import { repoRoot } from "@ef-harness/test-kit";

// The helpers take the coordinator only for its shape; none of them reads it.
const NO_COORDINATOR = undefined as never;

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-final-audit-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("final audit checkout reads (async git)", () => {
  it("readCheckoutSnapshot lists the tracked files of a real repo and picks src/index.ts as the entry", async () => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "src", "index.ts"), "export const a = 1;\n");
    fs.writeFileSync(path.join(root, "README.md"), "# demo\n");
    execFileSync("git", ["add", "-A"], { cwd: root });

    const snapshot = await readCheckoutSnapshot(NO_COORDINATOR, root);

    expect(snapshot.files.map((file) => file.path).sort()).toEqual(["README.md", "src/index.ts"]);
    expect(snapshot.files.find((file) => file.path === "src/index.ts")?.content).toBe("export const a = 1;\n");
    expect(snapshot.entryFile).toBe("src/index.ts");
  });

  it("readCheckoutSnapshot over a folder that is not a repo gives no files and the default entry", async () => {
    const snapshot = await readCheckoutSnapshot(NO_COORDINATOR, root);
    expect(snapshot).toEqual({ files: [], entryFile: "src/index.ts" });
  });

  it("gitRevParse returns null for a ref that does not exist (the failed-git shape)", async () => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    expect(await gitRevParse(NO_COORDINATOR, root, "refs/heads/does-not-exist")).toBeNull();
  });

  it("gitDiffForPaths returns an empty string when git fails (the failed-git shape)", async () => {
    expect(await gitDiffForPaths(NO_COORDINATOR, root, "0000000", "1111111", [])).toBe("");
  });
});
