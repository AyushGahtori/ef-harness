import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AstContractAndSeamScanner,
  AuthorityOrderResolver,
  BUILTIN_RADAR_RULE_PACK,
  CombinationDagSynthesizer,
  CombinationPlanValidator,
  ConfigurableRedFlagRadar,
  DomainChunkPartitioner,
  WorktreeAndBranchInventoryScanner,
  computeRadarFingerprint,
  type InventoryUnit,
  type SeamFinding,
} from "../../src/combination/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: readonly string[]): string {
  const res = spawnSync(
    "git",
    ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@ef.local", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8", windowsHide: true, shell: false },
  );
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Wave 6 Combination Scanners (Layers 1-4) & Planner", () => {
  it("Layer 1: classifies merged, unmerged, dirty (staged+unstaged+binary), and superseded_empty branches", () => {
    const repo = makeTempDir("ef-l1-repo-");
    git(repo, ["init", "-b", "main"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# base\n", "utf8");
    git(repo, ["add", "README.md"]);
    git(repo, ["commit", "-m", "base"]);

    git(repo, ["checkout", "-b", "harness/integration"]);
    git(repo, ["checkout", "-b", "task/010-merged"]);
    fs.writeFileSync(path.join(repo, "merged.txt"), "merged\n", "utf8");
    git(repo, ["add", "merged.txt"]);
    git(repo, ["commit", "-m", "task 010"]);
    git(repo, ["checkout", "harness/integration"]);
    git(repo, ["merge", "--no-ff", "task/010-merged", "-m", "integrate 010"]);

    git(repo, ["checkout", "-b", "task/020-unmerged", "main"]);
    fs.writeFileSync(path.join(repo, "unmerged.ts"), "export const x = 1;\n", "utf8");
    git(repo, ["add", "unmerged.ts"]);
    git(repo, ["commit", "-m", "task 020"]);

    git(repo, ["checkout", "-b", "task/162-real", "main"]);
    fs.writeFileSync(path.join(repo, "sprite.ts"), "export const sprite = 1;\n", "utf8");
    git(repo, ["add", "sprite.ts"]);
    git(repo, ["commit", "-m", "task 162 real"]);

    git(repo, ["checkout", "-b", "task/162-empty", "main"]);
    fs.mkdirSync(path.join(repo, ".agent-handoffs"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".agent-handoffs", "task-162.md"), "status: in_progress\n", "utf8");
    git(repo, ["add", ".agent-handoffs/task-162.md"]);
    git(repo, ["commit", "-m", "empty handoff only"]);

    git(repo, ["checkout", "main"]);
    const wtDir = makeTempDir("ef-l1-wt-");
    fs.rmSync(wtDir, { recursive: true, force: true });
    git(repo, ["worktree", "add", "-b", "task/048-dirty", wtDir, "main"]);
    fs.writeFileSync(path.join(wtDir, "staged.ts"), "export const a = 1;\n", "utf8");
    git(wtDir, ["add", "staged.ts"]);
    fs.writeFileSync(path.join(wtDir, "staged.ts"), "export const a = 2;\n", "utf8");
    fs.writeFileSync(path.join(wtDir, "untracked.ts"), "export const b = 3;\n", "utf8");

    const patchOut = makeTempDir("ef-l1-patches-");
    const scanner = new WorktreeAndBranchInventoryScanner({
      repoRoot: repo,
      mainBranch: "main",
      integrationBranch: "harness/integration",
      patchOutputDir: patchOut,
    });
    const inv = scanner.scan();

    const byBranch = new Map(inv.units.map((u) => [u.branch, u]));
    expect(byBranch.get("task/010-merged")?.classification).toBe("already_merged");
    expect(byBranch.get("task/020-unmerged")?.classification).toBe("active_unmerged");
    expect(byBranch.get("task/048-dirty")?.classification).toBe("dirty_delta_present");
    expect(byBranch.get("task/162-empty")?.classification).toBe("superseded_empty");
    expect(inv.exclusions.map((e) => e.branch)).toContain("task/162-empty");

    expect(inv.patches.length).toBe(1);
    const patchFile = inv.patches[0]!.patchPath!;
    const cleanWt = makeTempDir("ef-l1-apply-");
    fs.rmSync(cleanWt, { recursive: true, force: true });
    git(repo, ["worktree", "add", "--detach", cleanWt, "main"]);
    git(cleanWt, ["apply", "--check", patchFile]);
  });

  it("Layer 2: detects empty barrels, duplicate symbols, shadow ports, SQL CHECK, Python AST, and undeclared deps", async () => {
    const scanner = new AstContractAndSeamScanner();
    const summary = await scanner.scan({
      integrationChangedFiles: ["packages/demo/src/index.ts"],
      workspacePackages: new Set(["@ef-harness/shared-contracts"]),
      manifests: [
        {
          packageRoot: "packages/demo",
          siblingFileCount: 3,
          manifestContent: JSON.stringify({
            name: "@ef-harness/demo",
            dependencies: {},
          }),
        },
      ],
      unitFiles: [
        {
          unitId: "u1",
          relPath: "packages/demo/src/index.ts",
          content: `export const packageIdentity = { name: "@ef-harness/demo" };\n`,
        },
        {
          unitId: "u1",
          relPath: "packages/demo/src/store-a.ts",
          content: [
            `import { z } from "zod";`,
            `export interface Store { get(id: string): string; }`,
            `export class InMemoryStore {}`,
            `export function createStore() { return new InMemoryStore(); }`,
            `export const method = "kb.get";`,
          ].join("\n"),
        },
        {
          unitId: "u2",
          relPath: "packages/demo/src/store-b.ts",
          content: `export interface Store { fetch(id: string): Promise<string>; }\n`,
        },
        {
          unitId: "u3",
          relPath: "schema/state.sql",
          content: `CREATE TABLE path_leases (\n  mode TEXT NOT NULL CHECK (mode IN ('intent', 'granted'))\n);\n`,
        },
        {
          unitId: "u4",
          relPath: "services/worker.py",
          content: `class FakeQueue:\n    pass\n\ndef process_job():\n    return True\n`,
        },
      ],
    });

    expect(summary.sharedFileCollisions.has("packages/demo/src/index.ts")).toBe(true);
    expect(summary.emptyBarrels.length).toBe(1);
    expect(summary.duplicateSymbols.some((d) => d.symbolName === "Store")).toBe(true);
    expect(summary.shadowPorts.some((s) => s.candidate.symbolName === "InMemoryStore" && s.candidate.wiredAsDefaultInFactory)).toBe(true);
    expect(summary.contractLiterals.some((c) => c.hit.literal === "kb.get" && c.hit.kind === "rpc_method")).toBe(true);
    expect(summary.dependencyIssues.some((d) => d.issue.packageName === "zod" && d.issue.issue === "undeclared_runtime_dep")).toBe(true);
    expect(summary.sqlConstraints.some((c) => c.constraint.tableName === "path_leases" && c.constraint.allowedValues.includes("granted"))).toBe(true);
  });

  it("Layer 3: catches 12-point radar defects and respects BaselineDebtManifest", () => {
    const radar = new ConfigurableRedFlagRadar(BUILTIN_RADAR_RULE_PACK);
    const baselineSnippet = "const db = new DatabaseSync('local.db');";
    const baselineFp = computeRadarFingerprint(
      "R3_ROGUE_SQLITE_DRIVER_OUTSIDE_DB",
      "packages/legacy/src/old.ts",
      baselineSnippet,
    );

    const hits = radar.scanFiles(
      [
        {
          relPath: "apps/renderer/src/bad.ts",
          content: `import fs from "node:fs";\n`,
          isActiveBranchFile: true,
        },
        {
          relPath: "packages/legacy/src/old.ts",
          content: `${baselineSnippet}\n`,
          isActiveBranchFile: false,
        },
        {
          relPath: "tests/e2e/fake.test.ts",
          content: `import { run } from "../../packages/integrator/src/index.ts";\n`,
          isActiveBranchFile: true,
        },
      ],
      { fingerprints: new Set([baselineFp]) },
    );

    const rendererHit = hits.find((h) => h.ruleId === "R4_NODE_BUILTIN_IN_BROWSER_RENDERER");
    expect(rendererHit?.classification).toBe("new_defect");

    const legacyHit = hits.find((h) => h.ruleId === "R3_ROGUE_SQLITE_DRIVER_OUTSIDE_DB");
    expect(legacyHit?.classification).toBe("baseline_debt");

    const e2eHit = hits.find((h) => h.ruleId === "R8_FAKE_RELATIVE_TS_E2E_IMPORT");
    expect(e2eHit?.classification).toBe("new_defect");
  });

  it("Layer 4 + AuthorityOrderResolver + DagSynthesizer + 8-Check Validator", () => {
    const resolver = new AuthorityOrderResolver();
    const c08 = resolver.resolve({
      findingId: "F-079",
      claims: [
        {
          unitId: "plan",
          rank: 6,
          claim: "path_leases.mode IN ('exclusive')",
          citation: "combination_task.md:C08",
          path: "combination_task.md",
          excerpt: "mode = 'exclusive'",
        },
        {
          unitId: "schema",
          rank: 1,
          claim: "path_leases.mode IN ('intent', 'granted')",
          citation: "schema/state.sql:692",
          path: "schema/state.sql",
          excerpt: "CHECK (mode IN ('intent', 'granted'))",
        },
      ],
    });
    expect(c08.resolvedByRank).toBe(1);
    expect(c08.isUnresolvableBlocker).toBe(false);
    expect(c08.canonicalClaim).toContain("granted");

    const genuineBlocker = resolver.resolve({
      findingId: "F-999",
      claims: [
        { unitId: "a", rank: 1, claim: "mode A", citation: "schema/state.sql:1", path: "schema/state.sql", excerpt: "A" },
        { unitId: "b", rank: 1, claim: "mode B", citation: "architecture-deep-review.md:10", path: "architecture-deep-review.md", excerpt: "B" },
      ],
    });
    expect(genuineBlocker.isUnresolvableBlocker).toBe(true);

    const units: InventoryUnit[] = [
      {
        id: "u-001",
        taskNumber: "001",
        branch: "task/001-contracts",
        commitSha: "aaaa111",
        shortSha: "aaaa111",
        authorTimestamp: 1,
        commitSubject: "contracts",
        worktreePath: null,
        worktreeMissing: false,
        detachedHead: false,
        classification: "active_unmerged",
        changedFiles: ["packages/shared-contracts/src/index.ts"],
        dirtyFiles: [],
        dirtyPatchIds: [],
      },
      {
        id: "u-002",
        taskNumber: "002",
        branch: "task/002-db",
        commitSha: "bbbb222",
        shortSha: "bbbb222",
        authorTimestamp: 2,
        commitSubject: "db",
        worktreePath: null,
        worktreeMissing: false,
        detachedHead: false,
        classification: "active_unmerged",
        changedFiles: ["packages/db/src/index.ts"],
        dirtyFiles: [],
        dirtyPatchIds: [],
      },
      {
        id: "u-003",
        taskNumber: "003-excl",
        branch: "task/003-empty",
        commitSha: "cccc333",
        shortSha: "cccc333",
        authorTimestamp: 3,
        commitSubject: "empty",
        worktreePath: null,
        worktreeMissing: false,
        detachedHead: false,
        classification: "superseded_empty",
        changedFiles: [],
        dirtyFiles: [],
        dirtyPatchIds: [],
        excludedReason: "superseded",
      },
    ];

    const chunker = new DomainChunkPartitioner({ minChunkSize: 1, maxChunkSize: 4 });
    const chunks = chunker.partition({ units });
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks[0]!.passIndex).toBe(1);

    const findings: SeamFinding[] = [
      {
        id: "F-001",
        unitIds: ["u-002"],
        category: "VOCAB_OR_ENUM_DRIFT",
        radarCategory: 7,
        severity: "HIGH",
        status: "CONFIRMED",
        summary: "Use intent|granted",
        producerLocation: "schema/state.sql:692",
        consumerLocation: "packages/db/src/index.ts:10",
        exactEdit: "Replace exclusive with granted",
        proofAssertion: "schema-test passes",
      },
    ];

    const synth = new CombinationDagSynthesizer();
    const plan = synth.synthesize({
      goal: "Combine Wave 6 test units",
      sourcesRead: ["schema/state.sql"],
      inventory: {
        repoRoot: "/tmp/repo",
        mainBranch: "main",
        mainSha: "0000000",
        integrationBranch: "harness/integration",
        integrationSha: "0000000",
        units,
        patches: [],
        exclusions: [{ unitId: "u-003", taskNumber: "003", branch: "task/003-empty", reason: "superseded" }],
        scannedAt: 1,
      },
      findings,
      resolutions: [c08],
      sizingTier: "S",
    });

    const validator = new CombinationPlanValidator();
    const validReport = validator.validate(plan);
    expect(validReport.valid).toBe(true);
    expect(validReport.checks.every((c) => c.passed)).toBe(true);

    const vaguePlan = {
      ...plan,
      renderedMarkdown: `${plan.renderedMarkdown}\n- merge and fix conflicts\n`,
    };
    const invalidReport = validator.validate(vaguePlan);
    expect(invalidReport.valid).toBe(false);
    expect(invalidReport.checks.find((c) => c.checkNumber === 6)?.passed).toBe(false);
  });
});
