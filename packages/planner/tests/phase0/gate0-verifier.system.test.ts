// covers: AREA-PLAN — gate0 passes a good attempt and refuses a bad one
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitRepo, type GitRepo } from "@ef-harness/test-kit";
import { GitIntegrationRepo } from "../../src/phase0/git-repo.js";
import { buildGate0Receipt, wave1MayStart } from "../../src/phase0/schema.js";
import type { Gate0Evaluation } from "../../src/phase0/verifier.js";
import { verifierFor } from "./support.js";

const gitConfig = path.join(os.tmpdir(), `ef-gitconfig-${process.pid}-gate0`);
fs.writeFileSync(gitConfig, "");
// Cheap git for this file: skip system and global config, and turn off housekeeping and fsync.
Object.assign(process.env, {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: gitConfig,
  GIT_CONFIG_COUNT: "4",
  GIT_CONFIG_KEY_0: "gc.auto",
  GIT_CONFIG_VALUE_0: "0",
  GIT_CONFIG_KEY_1: "maintenance.auto",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "core.fsync",
  GIT_CONFIG_VALUE_2: "none",
  GIT_CONFIG_KEY_3: "core.fscache",
  GIT_CONFIG_VALUE_3: "true",
});

const disposers: Array<() => Promise<void>> = [];
let source: GitRepo | null = null;
let repoRoot = "";

beforeAll(() => {
  source = gitRepo("one-commit");
  // The kit deletes every tempDir after each test. Keep one copy for both tests in this file.
  repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gate0-repo-"));
  fs.cpSync(source.dir, repoRoot, { recursive: true });
});

afterAll(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  fs.rmSync(repoRoot, { recursive: true, force: true });
  fs.rmSync(gitConfig, { force: true });
});

function input(pass: boolean) {
  return {
    activeTaskIds: ["P0.B1"],
    capabilities: { database: false, auth: false, ui: false },
    expectedLockfileHash: null,
    playwrightBrowserAvailable: false,
    baseline: {
      async run() {
        return {
          results: [{ id: "typecheck", status: pass ? ("pass" as const) : ("fail" as const), preExisting: false }],
        };
      },
    },
    brownfield: true,
  };
}

function receiptFor(evaluation: Gate0Evaluation, sha: string) {
  return buildGate0Receipt({
    projectId: "web",
    status: evaluation.status,
    integrationSha: sha,
    repairAttempts: 0,
    commands: evaluation.commands,
    checks: evaluation.checks,
    failingTaskId: evaluation.failingTaskId,
    failureKind: evaluation.failureKind,
    styleguideThumbnail: evaluation.styleguideThumbnail,
    escalated: false,
    quarantine: evaluation.quarantine,
    recordedAt: 1,
  });
}

describe("FoundationGate0Verifier", () => {
  it("passes a good attempt and unlocks Wave 1 only for that sha", async () => {
    const repo = GitIntegrationRepo.open(repoRoot);
    const { verifier, testEnv } = verifierFor(repo);
    disposers.push(() => testEnv.dispose());
    const evaluation = await verifier.verify(input(true));
    expect(evaluation.status).toBe("PASS");
    expect(evaluation.failureKind).toBeNull();
    const head = await repo.head();
    const receipt = receiptFor(evaluation, head);
    const other = head.endsWith("0") ? `${head.slice(0, -1)}1` : `${head.slice(0, -1)}0`;
    expect(wave1MayStart(receipt, head)).toBe(true);
    expect(wave1MayStart(receipt, other)).toBe(false);
  });

  it("refuses a bad attempt and does not unlock Wave 1", async () => {
    const repo = GitIntegrationRepo.open(repoRoot);
    const { verifier, testEnv } = verifierFor(repo);
    disposers.push(() => testEnv.dispose());
    const evaluation = await verifier.verify(input(false));
    expect(evaluation.status).toBe("FAIL");
    expect(evaluation.failureKind).toBe("baseline_failed");
    const head = await repo.head();
    expect(wave1MayStart(receiptFor(evaluation, head), head)).toBe(false);
  });
});
