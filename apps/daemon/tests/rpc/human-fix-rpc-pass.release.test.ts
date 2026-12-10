// covers: AREA-RPC — human fix rpc commits the edits and reports every check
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

/**
 * `humanFix.start` and `humanFix.status` (MUST 2). These run the integrator's real HumanFixFlowEngine against a temporary git
 * repo and a temporary human-fix state DB. The clean verifier is a named double (the real verifier is not connected to the
 * daemon yet); the default verifier is the unconnected one, which must report that nothing was checked.
 */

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

/** A temporary project: a git checkout with one base commit, and a human-fix state DB holding one escalated task. */
function project(taskId = "T-6") {
  const root = tempDir("ef-humanfix-rpc");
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

/** A named verifier double: every stage passes. */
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

describe("humanFix.start: the person's edits are verified clean and reported (MUST 2)", () => {
  it("a pass commits the person's edits under their own authorship and lists every check that ran", async () => {
    const { repo, stateFile, host } = project();
    write(repo, "src/features/orders/handler.ts", "export const status = 422;\n");

    const result = await runHumanFixStart({ ...host, verifier: PassingVerifier() }, { taskId: "T-6", entry: "chat" });

    expect(result.status).toBe("pass");
    expect(result.failedCheckIds).toEqual([]);
    expect(result.checked.map((check) => check.id)).toEqual(["typecheck", "unit"]);
    expect(result.commitSha).toBe(git(repo, ["rev-parse", "HEAD"]));
    expect(git(repo, ["log", "-1", "--format=%an"])).toBe(IDENTITY.name);

    const status = runHumanFixStatus({ stateFile }, { taskId: "T-6" });
    expect(status.found).toBe(true);
    expect(status.verificationStatus).toBe("pass");
    expect(status.humanAuthoredPaths).toContain("src/features/orders/handler.ts");
  });

  it("a request without a task id is refused", async () => {
    const { host } = project();
    await expect(runHumanFixStart(host, {})).rejects.toThrow("humanFix needs a taskId");
  });
});