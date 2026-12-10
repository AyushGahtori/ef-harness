// covers: AREA-RPC — human fix rpc edge cases and status (release tier)
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HumanFixStateDb } from "@ef-harness/integrator";
import { afterEach, describe, expect, it } from "vitest";
import {
  runHumanFixStart,
  runHumanFixStatus,
  unconnectedCleanVerifier,
  type HumanFixHost,
  type HumanFixVerifier,
} from "../../src/rpc/human-fix-rpc.js";
import { tempDir } from "@ef-harness/test-kit";

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

const IDENTITY = { name: "Ayush Test", email: "ayush-test@example.com" };

function git(repo: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", windowsHide: true }).trim();
}

function write(repo: string, relative: string, text: string): void {
  const full = path.join(repo, ...relative.split("/"));
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text, "utf8");
}

function project(taskId = "T-6") {
  const root = tempDir("ef-humanfix-rpc-release");
  roots.push(root);
  const repo = path.join(root, "repo");
  mkdirSync(repo);
  git(repo, ["init", "--initial-branch=harness/integration"]);
  git(repo, ["config", "core.autocrlf", "false"]);
  git(repo, ["config", "user.name", IDENTITY.name]);
  git(repo, ["config", "user.email", IDENTITY.email]);
  write(repo, "README.md", "base\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "base"]);
  const stateFile = path.join(root, "human-fix.db");
  const state = HumanFixStateDb.open(stateFile);
  state.seedTask({ taskId, featureId: "F-Orders", state: "ESCALATED", writeScope: ["src/features/orders/handler.ts"] });
  state.close();
  const host: HumanFixHost = { repo, stateFile, verifier: unconnectedCleanVerifier };
  return { repo, stateFile, host };
}

function PassingVerifier(): HumanFixVerifier {
  return {
    async run(_taskId, commitSha) {
      return {
        ok: true,
        stages: [
          { id: "typecheck", label: "typecheck", ok: true },
          { id: "unit", label: "unit tests", ok: true },
        ],
        commitSha,
        author: IDENTITY,
        trailers: {},
      };
    },
  };
}

function FailingVerifier(): HumanFixVerifier {
  return {
    async run(_taskId, commitSha) {
      return {
        ok: false,
        stages: [
          { id: "typecheck", label: "typecheck", ok: true },
          { id: "unit", label: "unit tests", ok: false, detail: "expected 422, got 200" },
        ],
        commitSha,
        author: IDENTITY,
        trailers: {},
      };
    },
  };
}

describe("humanFix.start: the person's edits are verified clean and reported (MUST 2)", () => {
  it("a failed check reports what was checked and which failed; the commit is kept but not marked verified", async () => {
    const { repo, stateFile, host } = project();
    write(repo, "src/features/orders/handler.ts", "export const status = 200;\n");
    const before = git(repo, ["rev-parse", "HEAD"]);

    const result = await runHumanFixStart({ ...host, verifier: FailingVerifier() }, { taskId: "T-6", entry: "chat" });

    expect(result.status).toBe("fail");
    expect(result.failedCheckIds).toEqual(["unit"]);
    expect(result.reason).toBe("Failed checks: unit.");
    expect(result.checked.find((check) => check.id === "unit")).toMatchObject({ ok: false, detail: "expected 422, got 200" });
    expect(result.commitSha).not.toBe(before);
    expect(runHumanFixStatus({ stateFile }, { taskId: "T-6" }).verificationStatus).not.toBe("pass");
  });

  it("the default verifier checks nothing and says so, so a fix is never reported as passing", async () => {
    const { repo, host } = project();
    write(repo, "src/features/orders/handler.ts", "export const status = 200;\n");

    const result = await runHumanFixStart(host, { taskId: "T-6" });

    expect(result.status).toBe("fail");
    expect(result.failedCheckIds).toEqual(["clean_verifier"]);
    expect(result.checked[0]?.detail).toContain("nothing was checked");
  });

  it("an unknown task is refused before anything is committed", async () => {
    const { repo, host } = project("T-6");
    write(repo, "src/features/orders/handler.ts", "export const status = 200;\n");
    const before = git(repo, ["rev-parse", "HEAD"]);

    await expect(runHumanFixStart({ ...host, verifier: PassingVerifier() }, { taskId: "T-404" })).rejects.toThrow(/not found/);
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(before);
  });
});

describe("humanFix.status: where a task stands in its human fix (MUST 2)", () => {
  it("reports a seeded task and reports an unknown one as not found, without an error", () => {
    const { stateFile } = project("T-6");
    expect(runHumanFixStatus({ stateFile }, { taskId: "T-6" })).toMatchObject({ found: true, taskId: "T-6", state: "ESCALATED" });
    expect(runHumanFixStatus({ stateFile }, { taskId: "T-404" })).toMatchObject({ found: false, taskId: "T-404", state: null });
  });
});