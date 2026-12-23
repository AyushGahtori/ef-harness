// covers: AREA-EXEC — stage 0 sidecars: parses the canonical sidecar and reads sidecars in file-name order
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUILTIN_RADAR_RULE_PACK,
  SidecarValidationError,
  findUndeclaredImports,
  listDirtyEntries,
  parseTaskExportSidecar,
  pruneSupersededBranches,
  radarFingerprint,
  readTaskExportSidecars,
  renderShiftLeftFeedback,
  runShiftLeftGate,
  scanRedFlagRadar,
  stage0GlobToRegExp,
} from "../../src/index.js";
import { repoRoot } from "@ef-harness/test-kit";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "ef-stage0-"));
  roots.push(root);
  return root;
}

function write(root: string, rel: string, text: string): void {
  const full = path.join(root, ...rel.split("/"));
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text, "utf8");
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

const SAMPLE = {
  schemaVersion: "ef-sidecar@1",
  taskId: "task-042",
  packageRoot: "packages/billing",
  barrelExports: [
    { fromFile: "./webhooks/verify-signature.js", symbols: ["verifyStripeWebhookSignature"], typeOnlySymbols: ["WebhookVerificationResult"] },
  ],
  dependencyRequests: [{ name: "stripe", requestedRange: "^17.5.0", scope: "dependencies" }],
  routeOrRpcRegistrations: [
    { registryId: "http_api_v1", key: "POST /api/v1/billing/webhooks/stripe", importFile: "@acme/billing", handlerSymbol: "verifyStripeWebhookSignature" },
  ],
  runtimeAssetGlobs: ["templates/invoice-receipt.html"],
};

describe("stage 0 sidecars", () => {
  it("parses the canonical sidecar and reads sidecars in file-name order", () => {
    expect(parseTaskExportSidecar(SAMPLE)).toEqual(SAMPLE);
    const root = tempRoot();
    write(root, ".harness/exports/task-b.json", JSON.stringify({ ...SAMPLE, taskId: "task-b" }));
    write(root, ".harness/exports/task-a.json", JSON.stringify({ ...SAMPLE, taskId: "task-a", packageRoot: "./" }));
    const loaded = readTaskExportSidecars(root);
    expect(loaded.map((item) => item.path)).toEqual([".harness/exports/task-a.json", ".harness/exports/task-b.json"]);
    expect(loaded[0]?.sidecar.packageRoot).toBe(".");
  });

  it("rejects unknown keys, unsafe paths and non-identifiers, listing every issue", () => {
    let caught: unknown;
    try {
      parseTaskExportSidecar({
        ...SAMPLE,
        extra: true,
        packageRoot: "../outside",
        barrelExports: [{ fromFile: "webhooks/x.ts", symbols: ["not-an-id"] }],
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SidecarValidationError);
    const issues = (caught as SidecarValidationError).issues.join("\n");
    expect(issues).toContain("unknown key extra");
    expect(issues).toContain("packageRoot");
    expect(issues).toContain("fromFile");
    expect(issues).toContain("non-identifier");
  });
});

describe("stage 0 red-flag radar", () => {
  it("fires each built-in rule on its pattern and skips tests", () => {
    const oat = ["sk-ant", "-oat01-abc"].join("");
    const files = [
      { path: "packages/billing/src/index.ts", text: "export function packageIdentity() {}\n" },
      { path: "packages/billing/src/factory.ts", text: "const store = new InMemoryInvoiceStore();\n" },
      { path: "packages/billing/src/factory.test.ts", text: "const store = new InMemoryInvoiceStore();\n" },
      { path: "packages/billing/src/store.ts", text: "const db = new DatabaseSync(file);\n" },
      { path: "apps/renderer/src/view.tsx", text: 'import { readFileSync } from "node:fs";\n' },
      { path: "tests/e2e/flow.test.ts", text: 'import { run } from "../../packages/app/src/run.ts";\n' },
      { path: "packages/billing/src/sync.ts", text: 'spawnSync("git", ["status"]);\n' },
      { path: "packages/billing/src/secret.ts", text: `const token = "${oat}";\n` },
      { path: "packages/billing/src/button.tsx", text: "<a href=\"#\">x</a>\n" },
    ];
    const hits = scanRedFlagRadar(files);
    expect(new Set(hits.map((hit) => hit.ruleId))).toEqual(new Set(BUILTIN_RADAR_RULE_PACK.map((rule) => rule.id)));
    expect(hits.some((hit) => hit.path.endsWith(".test.ts") && hit.ruleId.startsWith("R2"))).toBe(false);
    const renderer = hits.find((hit) => hit.ruleId === "R4_NODE_BUILTIN_IN_BROWSER_RENDERER");
    expect(renderer).toMatchObject({ path: "apps/renderer/src/view.tsx", line: 1, severity: "CRITICAL" });
  });

  it("skips pre-existing debt by fingerprint, independent of line number", () => {
    const text = "\n\nconst store = new LocalCache();\n";
    const fingerprint = radarFingerprint("R2_SHADOW_INMEMORY_FACTORY_DEFAULT", "src/cache.ts", "const store = new LocalCache();");
    expect(scanRedFlagRadar([{ path: "src/cache.ts", text }])).toHaveLength(1);
    expect(scanRedFlagRadar([{ path: "src/cache.ts", text }], { baselineFingerprints: new Set([fingerprint]) })).toHaveLength(0);
  });

  it("converts globs with ** , * and braces", () => {
    expect(stage0GlobToRegExp("packages/*/src/**/*.{ts,tsx}").test("packages/a/src/x/y.tsx")).toBe(true);
    expect(stage0GlobToRegExp("packages/*/src/**/*.{ts,tsx}").test("packages/a/b/src/y.ts")).toBe(false);
    expect(stage0GlobToRegExp("**/tests/**").test("packages/a/tests/x.ts")).toBe(true);
    expect(stage0GlobToRegExp("src/index.ts").test("src/index.ts")).toBe(true);
  });
});

describe("stage 0 undeclared imports", () => {
  it("reports bare imports the nearest manifest does not declare, unless a sidecar requests them", () => {
    const root = tempRoot();
    write(root, "package.json", JSON.stringify({ name: "root", devDependencies: { vitest: "1" } }));
    write(root, "packages/app/package.json", JSON.stringify({ name: "@acme/app", dependencies: { zod: "^3" } }));
    const files = [
      {
        path: "packages/app/src/a.ts",
        text: [
          'import { z } from "zod";',
          'import type { Thing } from "@acme/app/types";',
          'import { join } from "node:path";',
          'import fs from "fs";',
          'import { local } from "./local.js";',
          'import React from "react";',
          'export * from "lodash/fp";',
          'const lazy = await import("stripe");',
        ].join("\n"),
      },
    ];
    const misses = findUndeclaredImports(root, files);
    expect(misses.map((miss) => miss.packageName)).toEqual(["react", "lodash", "stripe"]);
    expect(misses[0]).toMatchObject({ path: "packages/app/src/a.ts", line: 6, manifest: "packages/app/package.json" });
    const sidecar = parseTaskExportSidecar({
      ...SAMPLE,
      packageRoot: "packages/app",
      dependencyRequests: [{ name: "stripe", requestedRange: "^17", scope: "dependencies" }],
    });
    expect(findUndeclaredImports(root, files, [sidecar]).map((miss) => miss.packageName)).toEqual(["react", "lodash"]);
  });
});

describe("stage 0 hygiene and shift-left gate", () => {
  function repoWithBase(): string {
    const repo = tempRoot();
    git(repo, "init", "-q", "--initial-branch=main");
    write(repo, "package.json", JSON.stringify({ name: "app", dependencies: { zod: "^3" } }, null, 2));
    write(repo, "src/index.ts", "export {};\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "base");
    return repo;
  }

  it("lists staged, unstaged and untracked leftovers", async () => {
    const repo = repoWithBase();
    write(repo, "src/staged.ts", "export const a = 1;\n");
    git(repo, "add", "src/staged.ts");
    write(repo, "src/index.ts", "export const changed = true;\n");
    write(repo, "notes.txt", "left behind\n");
    const dirty = await listDirtyEntries(repo);
    expect(dirty.map((entry) => entry.path).sort()).toEqual(["notes.txt", "src/index.ts", "src/staged.ts"]);
  });

  it("refuses to prune in a developer checkout by default", async () => {
    const repo = repoWithBase();
    git(repo, "branch", "task/1-old");
    await expect(pruneSupersededBranches(repo, "main", ["task/1-old"])).rejects.toThrow(/consent/);
  });

  it("deletes an empty superseded branch and keeps one that still has commits", async () => {
    const repo = repoWithBase();
    git(repo, "branch", "task/164-old-attempt");
    git(repo, "checkout", "-q", "-b", "task/165-has-work");
    write(repo, "src/work.ts", "export const work = 1;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "work");
    git(repo, "checkout", "-q", "main");
    const pruned = await pruneSupersededBranches(repo, "main", ["task/164-old-attempt", "task/165-has-work", "task/999-gone"], {
      developerCheckout: false,
    });
    expect(pruned.map((item) => item.outcome)).toEqual(["deleted", "kept_has_commits", "missing"]);
    expect(git(repo, "branch", "--list", "task/164-old-attempt").trim()).toBe("");
  });

  it("blocks a task with radar hits, undeclared deps, a bad sidecar, a kernel-owned edit and leftovers", async () => {
    const repo = repoWithBase();
    git(repo, "checkout", "-q", "-b", "task/7");
    write(repo, "src/client/view.tsx", 'import { readFileSync } from "node:fs";\nimport chalk from "chalk";\n');
    write(repo, "src/index.ts", 'export * from "./client/view.js";\n');
    write(repo, ".harness/exports/task-7.json", JSON.stringify({ ...SAMPLE, taskId: "task-7", packageRoot: ".", extra: 1 }));
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "task 7");
    write(repo, "src/forgotten.ts", "export const lost = 1;\n");
    const result = await runShiftLeftGate({ worktree: repo, baseRef: "main", kernelOwnedGlobs: ["src/index.ts"] });
    expect(result.ok).toBe(false);
    const codes = new Set(result.findings.map((finding) => finding.code));
    expect(codes).toEqual(new Set(["dirty_worktree", "radar_hit", "undeclared_dependency", "invalid_sidecar", "kernel_owned_file_edited"]));
    const feedback = renderShiftLeftFeedback(result);
    expect(feedback).toContain("stage0 gate: blocked");
    expect(feedback).toContain("R4_NODE_BUILTIN_IN_BROWSER_RENDERER src/client/view.tsx:1");
  });

  it("passes a clean task that declares its dependency through a sidecar", async () => {
    const repo = repoWithBase();
    git(repo, "checkout", "-q", "-b", "task/8");
    write(repo, "src/client/view.tsx", 'import chalk from "chalk";\nexport const view = chalk;\n');
    write(
      repo,
      ".harness/exports/task-8.json",
      JSON.stringify({
        ...SAMPLE,
        taskId: "task-8",
        packageRoot: ".",
        barrelExports: [{ fromFile: "./client/view.js", symbols: ["view"] }],
        dependencyRequests: [{ name: "chalk", requestedRange: "^5.3.0", scope: "dependencies" }],
      }),
    );
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "task 8");
    const result = await runShiftLeftGate({ worktree: repo, baseRef: "main", kernelOwnedGlobs: ["src/index.ts", "package.json"] });
    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.sidecars.map((sidecar) => sidecar.taskId)).toEqual(["task-8"]);
    expect(renderShiftLeftFeedback(result)).toBe("stage0 gate: clean");
  });

  it("allows SQLite driver outside db/ when the repo has no database code module, and still blocks it when one exists", async () => {
    const noDbModuleRepo = repoWithBase();
    write(noDbModuleRepo, "db/schema.sql", "CREATE TABLE phase0_skeleton (id TEXT PRIMARY KEY);\n");
    git(noDbModuleRepo, "add", "-A");
    git(noDbModuleRepo, "commit", "-q", "-m", "phase0 sql only");
    git(noDbModuleRepo, "checkout", "-q", "-b", "task/sqlite-store");
    write(
      noDbModuleRepo,
      "src/taskstorage/task-store.ts",
      'import { DatabaseSync } from "node:sqlite";\nexport function open(p: string) { const db = new DatabaseSync(p); db.exec("CREATE TABLE IF NOT EXISTS tasks (id TEXT)"); return db; }\n',
    );
    git(noDbModuleRepo, "add", "-A");
    git(noDbModuleRepo, "commit", "-q", "-m", "add task store");
    const allowed = await runShiftLeftGate({ worktree: noDbModuleRepo, baseRef: "main" });
    expect(allowed.ok).toBe(true);
    expect(allowed.findings).toEqual([]);

    const withDbModuleRepo = repoWithBase();
    write(withDbModuleRepo, "src/db/connection.ts", "export const openDb = () => null;\n");
    git(withDbModuleRepo, "add", "-A");
    git(withDbModuleRepo, "commit", "-q", "-m", "add shared db module");
    git(withDbModuleRepo, "checkout", "-q", "-b", "task/rogue-store");
    write(
      withDbModuleRepo,
      "src/taskstorage/task-store.ts",
      'import { DatabaseSync } from "node:sqlite";\nexport function open(p: string) { return new DatabaseSync(p); }\n',
    );
    git(withDbModuleRepo, "add", "-A");
    git(withDbModuleRepo, "commit", "-q", "-m", "rogue driver");
    const blocked = await runShiftLeftGate({ worktree: withDbModuleRepo, baseRef: "main" });
    expect(blocked.ok).toBe(false);
    expect(blocked.findings.some((finding) => finding.ruleId === "R3_ROGUE_SQLITE_DRIVER_OUTSIDE_DB")).toBe(true);
  });
});
