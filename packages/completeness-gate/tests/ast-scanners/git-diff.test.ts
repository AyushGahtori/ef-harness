// covers: AREA-SPEC — ast-scanners git diff: parses name-status and numstat records, scans only the candidate diff
import { describe, expect, it } from "vitest";
import { StaticAuditAstEngine, parseNameStatusZ, parseNumstatZ } from "../../src/ast-scanners/index.js";
import type { GitExecResult, GitRunnerPort } from "../../src/ast-scanners/types.js";
import { MARKER_TODO, createContext, ruleIds } from "./support.js";

describe("ast-scanners git diff", () => {
  it("parses name-status and numstat records", () => {
    expect(parseNameStatusZ("A\0src/a.ts\0M\0src/b.ts\0D\0src/c.ts\0")).toEqual([
      { status: "A", path: "src/a.ts" },
      { status: "M", path: "src/b.ts" },
      { status: "D", path: "src/c.ts" },
    ]);
    expect(parseNameStatusZ("R100\0src/old.ts\0src/new.ts\0")).toEqual([
      { status: "M", path: "src/new.ts", oldPath: "src/old.ts" },
    ]);
    expect(parseNumstatZ("8\t2\tsrc/{old.ts => new.ts}\0")).toEqual(
      new Map([["src/new.ts", { additions: 8, deletions: 2 }]]),
    );
  });

  it("scans only the candidate diff from git", async () => {
    const unchanged = `// ${MARKER_TODO}: leave me\nexport const same = true;\n`;
    const files = {
      base: { "src/unchanged.ts": unchanged, "src/changed.ts": "export const value = 1;\n" },
      candidate: {
        "src/unchanged.ts": unchanged,
        "src/changed.ts": `export const value = 1;\n// ${MARKER_TODO}: handle error\n`,
      },
    };
    const engine = new StaticAuditAstEngine({
      gitRunner: fakeGitDiff(files, "src/changed.ts"),
      astGrep: { scan: () => Promise.resolve({ available: true, matches: [] }) },
    });
    const report = await engine.audit({
      repoRoot: "/fake/repo",
      baseRef: "base",
      candidateRef: "candidate",
      auditContext: createContext(),
    });
    expect(report.filesScanned).toEqual(["src/changed.ts"]);
    expect(ruleIds(report)).toContain("unfinished-marker");
    expect(report.hardFindings.every((finding) => finding.file === "src/changed.ts")).toBe(true);
  });
});

// A git port that answers only the read-only commands the audit issues, from an in-memory repo per ref.
function fakeGitDiff(refs: Record<string, Record<string, string>>, changedPath: string): GitRunnerPort {
  return {
    execGit(args): Promise<GitExecResult> {
      const command = args[0];
      if (command === "diff" && args.includes("--name-status")) return ok(`M\0${changedPath}\0`);
      if (command === "diff" && args.includes("--numstat")) return ok(`1\t0\t${changedPath}\0`);
      if (command === "show") {
        const spec = args[1] ?? "";
        const colon = spec.indexOf(":");
        const content = refs[spec.slice(0, colon)]?.[spec.slice(colon + 1)];
        return content === undefined ? fail() : ok(content);
      }
      return fail();
    },
  };
}

function ok(stdout: string): Promise<GitExecResult> {
  return Promise.resolve({ exitCode: 0, stdout, stderr: "", durationMs: 0 });
}

function fail(): Promise<GitExecResult> {
  return Promise.resolve({ exitCode: 128, stdout: "", stderr: "fatal: not in this fake repo", durationMs: 0 });
}
