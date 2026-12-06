import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TIER0_RECEIPT_KIND } from "../../src/merge-queue/constants.js";
import { gitOk, runGit } from "../../src/merge-queue/git.js";
import { ProjectMergeQueue, type Stage0QueueOptions } from "../../src/merge-queue/queue.js";
import type { DoneSnapshot, MergeFeatureRequest, ProjectIntegratorModel } from "../../src/merge-queue/types.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, rel: string, text: string): void {
  const full = path.join(root, ...rel.split("/"));
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text, "utf8");
}

const BASE_MANIFEST = `${JSON.stringify({ name: "@acme/app", version: "1.0.0", dependencies: { zod: "^3.0.0" } }, null, 2)}\n`;

function initRepo(repo: string): void {
  gitOk(repo, ["init", "--initial-branch=harness/integration"]);
  write(repo, "build.mjs", "console.log('build ok');\n");
  write(repo, "packages/app/package.json", BASE_MANIFEST);
  write(repo, "packages/app/src/index.ts", 'export { core } from "./core.js";\n');
  write(repo, "packages/app/src/core.ts", "export const core = 1;\n");
  gitOk(repo, ["add", "-A"]);
  gitOk(repo, ["commit", "-m", "base"]);
  gitOk(repo, ["checkout", "--detach"]);
}

function addFeature(repo: string, id: string, files: Record<string, string>): void {
  const branch = `harness/f/${id}`;
  gitOk(repo, ["branch", branch, "harness/integration"]);
  const slot = mkdtempSync(path.join(tmpdir(), "ef-feature-"));
  try {
    gitOk(repo, ["worktree", "add", slot, branch]);
    for (const [rel, text] of Object.entries(files)) write(slot, rel, text);
    gitOk(slot, ["add", "-A"]);
    gitOk(slot, ["commit", "-m", `feature ${id}`]);
  } finally {
    runGit(repo, ["worktree", "remove", "--force", slot]);
    rmSync(slot, { recursive: true, force: true });
  }
}

function featureTree(id: string, extra: Record<string, string>): Record<string, string> {
  const manifest = {
    id,
    routes: [`/${id}`],
    shortcuts: [],
    middleware: [],
    checks: [`features/${id}/journey.test.mjs`],
    sealed: [{ id: `${id}-3b`, step: "3b", script: `features/${id}/sealed/step-3b.test.mjs` }],
  };
  return {
    [`features/${id}/manifest.json`]: `${JSON.stringify(manifest, null, 2)}\n`,
    [`features/${id}/journey.test.mjs`]: `console.log(${JSON.stringify(id)});\n`,
    [`features/${id}/sealed/step-3b.test.mjs`]: "console.log('sealed');\n",
    ...extra,
  };
}

function snapshot(id: string): DoneSnapshot {
  return {
    tasks: [{ id: `T-${id}`, state: "MERGED_TO_FEATURE", briefVersion: 1, acceptedBriefVersion: 1, contracts: [{ id: `C-${id}`, pin: 1, currentVersion: 1 }] }],
    requirements: [{ id: `R-${id}`, kind: "spec_item", status: "passing" }],
    scopes: [`features/${id}/`],
    checks: [
      { id: `S-${id}`, gate: "static_audit", version: 1, status: "pass" },
      { id: `J-${id}`, gate: "feature_journey", version: 1, status: "pass" },
      { id: `B-${id}`, gate: "sealed_step_3b", version: 1, status: "pass" },
    ],
    screenBearing: false,
    openCcrIds: [],
    earlierDoneFeatureIds: [],
  };
}

function request(id: string): MergeFeatureRequest {
  return {
    featureId: id,
    featureRef: `refs/heads/harness/f/${id}`,
    spec: { id, title: `${id} title`, text: `${id} spec`, contracts: [] },
    snapshot: snapshot(id),
    taskIds: [`T-${id}`],
    requirementIds: [`R-${id}`],
    checkIds: [`S-${id}`, `J-${id}`, `B-${id}`],
    journeyEntryPoint: `/${id}`,
    staticAuditPaths: [`features/${id}/`],
  };
}

function sidecar(taskId: string, fromFile: string, symbol: string, dep?: [string, string]): string {
  return JSON.stringify({
    schemaVersion: "ef-sidecar@1",
    taskId,
    packageRoot: "packages/app",
    barrelExports: [{ fromFile, symbols: [symbol] }],
    dependencyRequests: dep ? [{ name: dep[0], requestedRange: dep[1], scope: "dependencies" }] : [],
    routeOrRpcRegistrations: [],
    runtimeAssetGlobs: [],
  });
}

async function withQueue(
  stage0: Stage0QueueOptions | undefined,
  run: (ctx: { repo: string; queue: ProjectMergeQueue; calls: () => number }) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), "ef-tier0-"));
  roots.push(root);
  const repo = path.join(root, "repo");
  mkdirSync(repo);
  initRepo(repo);
  let calls = 0;
  const model: ProjectIntegratorModel = () => {
    calls += 1;
    return { output: { blocked: true, reason: "the Tier-0 path must not call the integrator model" } };
  };
  const queue = new ProjectMergeQueue({
    repo,
    stateFile: path.join(root, "state.db"),
    runUnsandboxed: true,
    model,
    ...(stage0 ? { stage0 } : {}),
  });
  try {
    await run({ repo, queue, calls: () => calls });
  } finally {
    queue.close();
  }
}

function show(repo: string, spec: string): string {
  return gitOk(repo, ["show", spec]).stdout;
}

describe("Tier-0 pre-step in ProjectMergeQueue", () => {
  it("lands sidecar-only features with zero model calls and synthesizes barrel and dependencies", async () => {
    await withQueue(undefined, async ({ repo, queue, calls }) => {
      addFeature(repo, "F-Billing", featureTree("F-Billing", {
        "packages/app/src/billing.ts": "export const bill = 1;\n",
        ".harness/exports/T-F-Billing.json": sidecar("T-F-Billing", "./billing.js", "bill", ["stripe", "^17.5.0"]),
      }));
      addFeature(repo, "F-Mail", featureTree("F-Mail", {
        "packages/app/src/mail.ts": "export const mail = 1;\n",
        ".harness/exports/T-F-Mail.json": sidecar("T-F-Mail", "./mail.js", "mail", ["nodemailer", "^6.9.0"]),
      }));
      queue.enqueue(request("F-Billing"));
      queue.enqueue(request("F-Mail"));
      const report = await queue.drain();
      expect(report.evicted).toEqual([]);
      expect(report.landed.map((item) => item.featureId).sort()).toEqual(["F-Billing", "F-Mail"]);
      expect(calls()).toBe(0);
      const barrel = show(repo, "harness/integration:packages/app/src/index.ts");
      expect(barrel).toContain('export { core } from "./core.js";');
      expect(barrel).toContain('export { bill } from "./billing.js";');
      expect(barrel).toContain('export { mail } from "./mail.js";');
      const manifest = JSON.parse(show(repo, "harness/integration:packages/app/package.json")) as { dependencies: Record<string, string> };
      expect(manifest.dependencies).toEqual({ nodemailer: "^6.9.0", stripe: "^17.5.0", zod: "^3.0.0" });
      const receipts = report.tier0Receipts ?? [];
      expect(receipts.map((receipt) => receipt.mode)).toEqual(["tier0_auto", "tier0_auto"]);
      expect(receipts.every((receipt) => receipt.integratorModelCalls === 0)).toBe(true);
      expect(receipts.flatMap((receipt) => receipt.synthesizedPaths)).toContain("packages/app/src/index.ts");
      expect(queue.events().filter((event) => event.kind === TIER0_RECEIPT_KIND)).toHaveLength(2);
    });
  }, 120_000);

  it("repairs a package.json conflict between two branches without the model", async () => {
    await withQueue(undefined, async ({ repo, queue, calls }) => {
      const withDep = (name: string, range: string): string =>
        `${JSON.stringify({ name: "@acme/app", version: "1.0.0", dependencies: { zod: "^3.0.0", [name]: range } }, null, 2)}\n`;
      addFeature(repo, "F-A", featureTree("F-A", { "packages/app/package.json": withDep("chalk", "^5.3.0") }));
      addFeature(repo, "F-B", featureTree("F-B", { "packages/app/package.json": withDep("stripe", "^17.5.0") }));
      queue.enqueue(request("F-A"));
      queue.enqueue(request("F-B"));
      const report = await queue.drain();
      expect(report.evicted).toEqual([]);
      expect(report.landed.map((item) => item.featureId)).toEqual(["F-A", "F-B"]);
      expect(calls()).toBe(0);
      const manifest = JSON.parse(show(repo, "harness/integration:packages/app/package.json")) as { dependencies: Record<string, string> };
      expect(manifest.dependencies).toEqual({ chalk: "^5.3.0", stripe: "^17.5.0", zod: "^3.0.0" });
      const second = report.tier0Receipts?.find((receipt) => receipt.featureId === "F-B");
      expect(second).toMatchObject({
        mode: "tier0_auto",
        repairedConflictPaths: ["packages/app/package.json"],
        unresolvedConflictPaths: [],
      });
    });
  }, 120_000);

  it("records radar hits by default and evicts on them when asked", async () => {
    const tree = featureTree("F-View", { "apps/renderer/src/view.tsx": 'import { readFileSync } from "node:fs";\nexport const v = readFileSync;\n' });
    await withQueue(undefined, async ({ repo, queue }) => {
      addFeature(repo, "F-View", tree);
      queue.enqueue(request("F-View"));
      const report = await queue.drain();
      expect(report.landed.map((item) => item.featureId)).toEqual(["F-View"]);
      expect(report.tier0Receipts?.[0]).toMatchObject({
        mode: "tier0_with_findings",
        rejectionReasons: ["radar_hits_nonzero"],
        radarHits: [{ ruleId: "R4_NODE_BUILTIN_IN_BROWSER_RENDERER", path: "apps/renderer/src/view.tsx", line: 1, severity: "CRITICAL" }],
      });
    });
    await withQueue({ radarPolicy: "evict" }, async ({ repo, queue }) => {
      addFeature(repo, "F-View", tree);
      const before = queue.integrationSha();
      queue.enqueue(request("F-View"));
      const report = await queue.drain();
      expect(report.landed).toEqual([]);
      expect(report.evicted[0]).toMatchObject({ featureId: "F-View", kind: "gate" });
      expect(report.evicted[0]?.trace).toContain("R4_NODE_BUILTIN_IN_BROWSER_RENDERER apps/renderer/src/view.tsx:1");
      expect(queue.integrationSha()).toBe(before);
    });
  }, 120_000);

  it("refuses a branch whose sidecar collides with a landed export", async () => {
    await withQueue(undefined, async ({ repo, queue, calls }) => {
      addFeature(repo, "F-One", featureTree("F-One", {
        "packages/app/src/one.ts": "export const shared = 1;\n",
        ".harness/exports/T-F-One.json": sidecar("T-F-One", "./one.js", "shared"),
      }));
      addFeature(repo, "F-Two", featureTree("F-Two", {
        "packages/app/src/two.ts": "export const shared = 2;\n",
        ".harness/exports/T-F-Two.json": sidecar("T-F-Two", "./two.js", "shared"),
      }));
      queue.enqueue(request("F-One"));
      queue.enqueue(request("F-Two"));
      const report = await queue.drain();
      expect(report.landed.map((item) => item.featureId)).toEqual(["F-One"]);
      expect(report.evicted.map((item) => item.featureId)).toEqual(["F-Two"]);
      expect(report.evicted[0]?.trace).toContain("sidecar_synthesis_conflict");
      expect(report.evicted[0]?.trace).toContain("shared is exported from both ./one.js and ./two.js");
      expect(calls()).toBe(0);
    });
  }, 120_000);

  it("leaves the plain merge path untouched when stage 0 is disabled", async () => {
    await withQueue({ enabled: false }, async ({ repo, queue }) => {
      addFeature(repo, "F-Off", featureTree("F-Off", {
        "packages/app/src/off.ts": "export const off = 1;\n",
        ".harness/exports/T-F-Off.json": sidecar("T-F-Off", "./off.js", "off"),
      }));
      queue.enqueue(request("F-Off"));
      const report = await queue.drain();
      expect(report.landed.map((item) => item.featureId)).toEqual(["F-Off"]);
      expect(report.tier0Receipts).toEqual([]);
      expect(show(repo, "harness/integration:packages/app/src/index.ts")).toBe('export { core } from "./core.js";\n');
    });
  }, 120_000);
});
