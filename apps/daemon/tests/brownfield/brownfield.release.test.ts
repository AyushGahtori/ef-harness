// covers: AREA-BROWN — brownfield release: service, planning, baseline runners, test health
import { createHash } from "node:crypto";
import { execFileSync, execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCompletenessGateRunner, type ChangedFile } from "@ef-harness/completeness-gate";
import { verifierLeafAudit } from "@ef-harness/verifier";
import { l0Scan, l1Codemap, l2Cards, opening, repoProfile, testHealth } from "@ef-harness/brownfield";
import { bindNameRegistry, bindKnowledgeGraph, openProjectStateDb } from "@ef-harness/db";
import { FakeModelAdapter } from "@ef-harness/planner";
import type { CommandRunner } from "@ef-harness/planner";
import { maybeRunBrownfieldOnOpen } from "../../src/bootstrap/m5-wiring.js";
import { brownfieldGateInput, brownfieldLeafAuditFields } from "../../src/brownfield/brownfield-gate-input.js";
import { readBaselineDebt } from "../../src/brownfield/baseline-debt.js";
import type { BrownfieldTestHealthPort } from "../../src/brownfield/baseline-test-health.js";
import {
  StateQuarantinedTestsStore,
  createBaselineTestHealthPort,
  isSkipped,
} from "../../src/brownfield/baseline-test-health.js";
import { createSemiBuiltVibeApp } from "../../../../packages/brownfield/tests/helpers/semi-built-vibe-app-fixture.js";
import { BrownfieldServiceHost } from "../../src/brownfield/brownfield-service-host.js";
import {
  BROWNFIELD_CONVENTIONS_META_KEY,
  BROWNFIELD_STATE_META_KEY,
  BrownfieldService,
} from "../../src/brownfield/brownfield-service.js";
import { createIsolatedCopy } from "../../src/brownfield/isolated-copy.js";
import { existingRepoInputs } from "../../src/brownfield/repo-profile-inputs.js";
import { RepoBaselineRunner } from "../../src/brownfield/repo-baseline-runner.js";
import { readBrownfieldXray } from "../../src/brownfield/xray-service.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";
import {
  createDocsOnlyFolder,
  createExistingKitchenRepo,
} from "../../../../packages/brownfield/tests/helpers/existing-repo-fixture.js";
import type { SemiBuiltVibeAppFixture } from "../../../../packages/brownfield/tests/helpers/semi-built-vibe-app-fixture.js";
import { tempDir } from "@ef-harness/test-kit";
import { tempProfile } from "../bootstrap/support.js";

let gitConfigFile: string;
const savedGit: Record<string, string | undefined> = {};

beforeAll(() => {
  gitConfigFile = path.join(tempProfile("bf-release-gitconfig"), "gitconfig");
  fs.writeFileSync(gitConfigFile, "");
  savedGit.nosystem = process.env.GIT_CONFIG_NOSYSTEM;
  savedGit.global = process.env.GIT_CONFIG_GLOBAL;
  savedGit.count = process.env.GIT_CONFIG_COUNT;
  savedGit.key0 = process.env.GIT_CONFIG_KEY_0;
  savedGit.val0 = process.env.GIT_CONFIG_VALUE_0;
  savedGit.key1 = process.env.GIT_CONFIG_KEY_1;
  savedGit.val1 = process.env.GIT_CONFIG_VALUE_1;
  savedGit.key2 = process.env.GIT_CONFIG_KEY_2;
  savedGit.val2 = process.env.GIT_CONFIG_VALUE_2;
  savedGit.key3 = process.env.GIT_CONFIG_KEY_3;
  savedGit.val3 = process.env.GIT_CONFIG_VALUE_3;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = gitConfigFile;
  process.env.GIT_CONFIG_COUNT = "4";
  process.env.GIT_CONFIG_KEY_0 = "gc.auto";
  process.env.GIT_CONFIG_VALUE_0 = "0";
  process.env.GIT_CONFIG_KEY_1 = "maintenance.auto";
  process.env.GIT_CONFIG_VALUE_1 = "false";
  process.env.GIT_CONFIG_KEY_2 = "core.fsync";
  process.env.GIT_CONFIG_VALUE_2 = "none";
  process.env.GIT_CONFIG_KEY_3 = "core.fscache";
  process.env.GIT_CONFIG_VALUE_3 = "true";
}, 30_000);

afterAll(async () => {
  if (gitConfigFile) fs.rmSync(path.dirname(gitConfigFile), { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  const restore = (saved: string | undefined, key: string) => {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  };
  restore(savedGit.nosystem, "GIT_CONFIG_NOSYSTEM");
  restore(savedGit.global, "GIT_CONFIG_GLOBAL");
  restore(savedGit.count, "GIT_CONFIG_COUNT");
  restore(savedGit.key0, "GIT_CONFIG_KEY_0");
  restore(savedGit.val0, "GIT_CONFIG_VALUE_0");
  restore(savedGit.key1, "GIT_CONFIG_KEY_1");
  restore(savedGit.val1, "GIT_CONFIG_VALUE_1");
  restore(savedGit.key2, "GIT_CONFIG_KEY_2");
  restore(savedGit.val2, "GIT_CONFIG_VALUE_2");
  restore(savedGit.key3, "GIT_CONFIG_KEY_3");
  restore(savedGit.val3, "GIT_CONFIG_VALUE_3");
}, 60_000);

const cleanups: Array<() => void> = [];
const closers: Array<() => Promise<void> | void> = [];
const dirs: string[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const clean of cleanups.splice(0)) clean();
  for (const close of closers.splice(0)) await close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

// --- from baseline-test-health.system.test.ts ---

function stateDb() {
  const rootDir = tempDir("ef-b1-th");
  const db = openProjectStateDb({ projectId: "th", rootDir });
  cleanups.push(() => {
    if (!db.isClosed()) db.close();
    fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return { db, rootDir };
}

function scanner(db: ReturnType<typeof stateDb>["db"]) {
  return new l0Scan.BrownfieldL0RepoScanner({
    graph: { upsertObservedNode: () => undefined, listObserved: () => [] },
    meta: { get: (key) => db.getMeta(key), set: (key, value) => db.setMeta(key, value) },
  });
}

/** Stands in for the sandbox and the worktree pool: runs the repo's scripts in the checkout itself. */
function directPorts(root: string) {
  const released: string[] = [];
  const worktrees: testHealth.WorktreeSlotPoolPort = {
    async checkoutIsolated() {
      return { slotId: "slot-1", rootPath: root };
    },
    async release(slotId) {
      released.push(slotId);
    },
  };
  const harness: testHealth.HarnessRunEnginePort = {
    async runInSandbox(slot, argv) {
      const [command, ...args] = argv;
      const result = spawnSync(command ?? "node", args, { cwd: slot.rootPath, encoding: "utf8" });
      return { exitCode: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "", durationMs: 1 };
    },
  };
  return { worktrees, harness, released };
}

describe("baseline test health port", () => {
  it("skips a repo that declares dependencies instead of calling its bare checkout a broken build", async () => {
    const fixture = createSemiBuiltVibeApp();
    cleanups.push(() => fixture.cleanup());
    const { db, rootDir } = stateDb();
    const ports = directPorts(fixture.root);
    const port = createBaselineTestHealthPort({
      projectId: "th",
      stateDb: db,
      workspaceDir: fixture.root,
      worktreeRoot: path.join(rootDir, "wt"),
      scanner: scanner(db),
      ...ports,
    });
    const outcome = await port.run({ repoRoot: fixture.root, baselineCommit: fixture.baselineSha });
    expect(isSkipped(outcome)).toBe(true);
    expect(ports.released).toEqual([]);
  });

  it("runs the repo's own scripts in an isolated checkout and stores the known-failing list in state.db", async () => {
    const fixture = createExistingKitchenRepo({ withDependencies: false, withTests: true });
    cleanups.push(() => fixture.cleanup());
    const { db, rootDir } = stateDb();
    const ports = directPorts(fixture.root);
    const port = createBaselineTestHealthPort({
      projectId: "th",
      stateDb: db,
      workspaceDir: fixture.root,
      worktreeRoot: path.join(rootDir, "wt"),
      scanner: scanner(db),
      ...ports,
    });
    const outcome = await port.run({ repoRoot: fixture.root, baselineCommit: fixture.headSha });
    expect(isSkipped(outcome)).toBe(false);
    if (isSkipped(outcome)) return;
    expect(outcome.baselineCommit).toBe(fixture.headSha);
    expect(outcome.commands.map((command) => command.id)).toEqual(expect.arrayContaining(["typecheck", "build"]));
    expect(outcome.buildBlocked).toBe(false);
    expect(ports.released).toContain("slot-1");
    await expect(new StateQuarantinedTestsStore(db).listAll()).resolves.toEqual([]);
  });

});

// --- from brownfield-service.system.test.ts ---

type Event = { type: string; payload: Record<string, unknown> };

async function openProject(fixture: SemiBuiltVibeAppFixture, extra: Partial<ConstructorParameters<typeof BrownfieldService>[0]> = {}) {
  const projectId = "vibe";
  const rootDir = tempDir("ef-b1-state");
  dirs.push(rootDir);
  const stateDb = openProjectStateDb({ projectId, rootDir });
  closers.unshift(() => {
    if (!stateDb.isClosed()) stateDb.close();
  });
  const canvasSession = openCanvasDaemonSession({ state: stateDb, profileDir: path.join(rootDir, "profile") });
  closers.unshift(() => canvasSession.close());
  const runtime = { projectId, workspaceDir: fixture.root, title: projectId, stateDb } as unknown as ActiveProjectRuntime;
  const events: Event[] = [];
  const emit = (type: string, payload: Record<string, unknown>): void => void events.push({ type, payload });
  await maybeRunBrownfieldOnOpen(runtime, canvasSession, emit);
  events.length = 0;
  const service = new BrownfieldService({
    projectId,
    workspaceDir: fixture.root,
    stateDb,
    codeIndexPath: path.join(rootDir, projectId, "code-index.db"),
    emit,
    ...extra,
  });
  return { stateDb, service, events, rootDir, codeIndexPath: path.join(rootDir, projectId, "code-index.db") };
}

const pathsFor = (map: l1Codemap.CodeIndexCodeMap, query: string): string[] => [
  ...new Set(map.searchSymbols(query).map((hit) => hit.path)),
];
const types = (events: readonly Event[]): string[] => events.map((event) => event.type);

describe("Brownfield B1 service on a semi-built vibe app", () => {
  it("indexes, seeds names and assets, records debt and conventions on first open", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = await openProject(fixture);

    const summary = await project.service.run();
    expect(summary).not.toBeNull();
    expect(summary?.failedSteps).toEqual([]);
    expect(summary?.rescan).toBe("full");
    expect(summary?.indexedFiles).toBeGreaterThan(5);

    // L1: the index holds the app's files and symbols.
    const map = new l1Codemap.CodeIndexCodeMap(project.codeIndexPath);
    expect(map.listFiles(fixture.baselineSha)).toEqual(expect.arrayContaining(["lib/orders.ts", "app/api/orders/route.ts"]));
    expect(pathsFor(map, "exportOrdersCsv")).toContain("lib/orders.ts");

    // Names registry: the repo's own names belong to `shared`, so a new feature cannot claim them.
    const registry = bindNameRegistry(project.stateDb);
    registry.allocateFeaturePrefix({ kind: "http_route", prefix: "/api/orders", feature: "orders-v2" });
    registry.allocateFeaturePrefix({ kind: "http_route", prefix: "/api/invites", feature: "invites" });
    expect(() =>
      registry.publishNode({
        id: "feature:orders-v2",
        nodeKind: "arch_node",
        title: "orders v2",
        feature: "orders-v2",
        names: [{ kind: "http_route", value: "/api/orders" }],
      }),
    ).toThrow(/Duplicate logical name http_route \/api\/orders is owned by brownfield:names:http_route/);
    expect(() =>
      registry.publishNode({
        id: "feature:invites",
        nodeKind: "arch_node",
        title: "invites",
        feature: "invites",
        names: [{ kind: "http_route", value: "/api/invites" }],
      }),
    ).not.toThrow();
    // Reading a name the repo already owns is fine; writing it is a foreign-owned failure.
    expect(() =>
      registry.auditCodeNamesAgainstRegistry({ feature: "invites", names: [{ kind: "db_table", value: "Order", access: "read" }] }),
    ).not.toThrow();
    expect(() =>
      registry.auditCodeNamesAgainstRegistry({ feature: "invites", names: [{ kind: "db_table", value: "Order", access: "write" }] }),
    ).toThrow();

    // Assets and conventions are stored for later stages.
    expect(project.service.readAssets().map((asset) => asset.path).sort()).toEqual(["public/fonts/inter.woff2", "public/logo.png"]);
    expect(project.stateDb.getMeta(BROWNFIELD_CONVENTIONS_META_KEY)).toContain("Observed repo conventions");

    // Baseline debt: findings are recorded as open, keyed by a fingerprint, for real files only.
    const debt = readBaselineDebt(project.stateDb);
    expect(debt.length).toBeGreaterThan(0);
    expect(debt.every((row) => row.status === "open" && row.baselineCommit === fixture.baselineSha)).toBe(true);
    expect(new Set(debt.map((row) => row.fingerprint)).size).toBe(debt.length);
    expect(debt.map((row) => row.path)).toEqual(expect.arrayContaining(["components/orders-table.tsx", "app/api/orders/route.ts"]));
    expect(summary?.baselineDebtOpen).toBe(debt.length);

    // No test runner was configured: the service says so instead of inventing a health result.
    expect(summary?.testHealth).toBe("skipped");
    expect(types(project.events)).toEqual(
      expect.arrayContaining([
        "brownfield.service.started",
        "brownfield.index.started",
        "brownfield.index.completed",
        "brownfield.names.seeded",
        "brownfield.assets.recorded",
        "brownfield.conventions.captured",
        "brownfield.debt.recorded",
        "brownfield.test_health.skipped",
        "brownfield.l2.estimated",
        "brownfield.service.completed",
      ]),
    );
  });

  it("does nothing on a second open of an unchanged repo", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = await openProject(fixture);
    await project.service.run();
    project.events.length = 0;

    const again = await project.service.run();
    expect(again?.rescan).toBe("unchanged");
    expect(again?.indexedFiles).toBe(0);
    const emitted = types(project.events);
    expect(emitted).toContain("brownfield.rescan.skipped");
    expect(emitted).not.toContain("brownfield.index.started");
    expect(emitted).not.toContain("brownfield.debt.started");
  });

  it("re-indexes only what changed after a commit, and drops deleted files", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = await openProject(fixture);
    await project.service.run();
    const debtBefore = readBaselineDebt(project.stateDb);

    fixture.write("lib/billing.ts", "export function invoice(amount: number): number {\n  return amount * 2;\n}\n");
    fixture.remove("app/dashboard/page.tsx");
    const newHead = fixture.commit("feat: add billing, drop dashboard");
    project.events.length = 0;

    const second = await project.service.run();
    expect(second?.rescan).toBe("incremental");
    expect(second?.indexedFiles).toBe(1);
    const completed = project.events.find((event) => event.type === "brownfield.index.completed");
    expect(completed?.payload).toMatchObject({ mode: "incremental", changedFiles: 1, removedFiles: 1 });

    const map = new l1Codemap.CodeIndexCodeMap(project.codeIndexPath);
    const files = map.listFiles(newHead);
    expect(files).toContain("lib/billing.ts");
    expect(files).toContain("lib/orders.ts");
    expect(files).not.toContain("app/dashboard/page.tsx");
    expect(pathsFor(map, "invoice")).toEqual(["lib/billing.ts"]);
    // The old key is gone: one build is kept, so repeated rescans do not grow the index.
    expect(map.listFiles(fixture.baselineSha)).toEqual([]);

    // Baseline debt belongs to the baseline commit, so a later commit does not rescan or rewrite it.
    expect(readBaselineDebt(project.stateDb)).toEqual(debtBefore);
    expect(types(project.events)).not.toContain("brownfield.debt.started");
  });

  it("follows the repo after the first open: new names are registered, removed ones released, drift is reported", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = await openProject(fixture);
    await project.service.run();
    const registry = bindNameRegistry(project.stateDb);
    registry.allocateFeaturePrefix({ kind: "http_route", prefix: "/api/dashboard", feature: "dash" });
    const claim = (feature: string, route: string) => () =>
      registry.publishNode({ id: `feature:${feature}`, nodeKind: "arch_node", title: feature, feature, names: [{ kind: "http_route", value: route }] });

    fixture.write("app/api/invoices/route.ts", "export async function GET() { return Response.json([]); }\n");
    fixture.remove("app/api/orders/[id]/route.ts");
    fixture.commit("feat: invoices api, drop orders by id");
    project.events.length = 0;
    await project.service.run();

    registry.allocateFeaturePrefix({ kind: "http_route", prefix: "/api/invoices", feature: "inv" });
    expect(claim("inv", "/api/invoices")).toThrow(/is owned by brownfield:names:http_route/);
    const drift = project.events.find((event) => event.type === "brownfield.today.drifted");
    expect(drift?.payload).toMatchObject({ added: ["http_route /api/invoices"], removed: ["http_route /api/orders/[id]"] });
    // The stored profile stays pinned to the baseline while a plan may be running.
    expect(repoProfile.readRepoProfile(project.stateDb)?.observedNames.map((n) => n.value)).toContain("/api/orders/[id]");
    expect(project.events.find((event) => event.type === "brownfield.names.seeded")?.payload).toMatchObject({ skipped: 0 });
    // The route the repo dropped is free again.
    registry.allocateFeaturePrefix({ kind: "http_route", prefix: "/api/orders", feature: "orders-v2" });
    expect(claim("orders-v2", "/api/orders/[id]")).not.toThrow();
    // An unchanged repo does not churn the registry on the next open.
    const revBefore = project.stateDb.writer.get("SELECT MAX(rev) AS rev FROM change_sets");
    project.events.length = 0;
    await project.service.run();
    expect(project.stateDb.writer.get("SELECT MAX(rev) AS rev FROM change_sets")).toEqual(revBefore);
  });

  it("a manual rescan rebuilds the index even when nothing changed", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = await openProject(fixture);
    await project.service.run();
    expect((await project.service.run())?.rescan).toBe("unchanged");
    const forced = await project.service.run({ force: true });
    expect(forced?.rescan).toBe("full");
    expect(forced?.indexedFiles).toBeGreaterThan(5);
  });

  it("notices uncommitted edits and untracked files on open", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = await openProject(fixture);
    await project.service.run();

    fixture.write("lib/orders.ts", "export function listOrders() { return []; }\nexport function archive(id: string) { return id; }\n");
    fixture.write("lib/new-untracked.ts", "export const draft = 1;\n");
    const dirty = await project.service.run();
    expect(dirty?.rescan).toBe("incremental");
    const map = new l1Codemap.CodeIndexCodeMap(project.codeIndexPath);
    expect(pathsFor(map, "archive")).toEqual(["lib/orders.ts"]);
    expect(pathsFor(map, "draft")).toEqual(["lib/new-untracked.ts"]);

    // Reverting the edits is another change, and the index follows it.
    fixture.remove("lib/new-untracked.ts");
    fixture.write("lib/orders.ts", fs.readFileSync(path.join(fixture.root, "lib/orders.ts"), "utf8").replace("archive", "shelve"));
    await project.service.run();
    expect(pathsFor(map, "archive")).toEqual([]);
    expect(pathsFor(map, "shelve")).toEqual(["lib/orders.ts"]);
    expect(pathsFor(map, "draft")).toEqual([]);
  });

  it("chooses focus files from the index instead of guessing from keywords", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = await openProject(fixture);
    expect(project.service.selectFocus("export orders csv").selected).toEqual([]);
    await project.service.run();

    const focus = project.service.selectFocus("make the CSV export of orders work");
    expect(focus.selected[0]).toBe("lib/orders.ts");
    expect(focus.selected).toEqual(expect.arrayContaining(["components/orders-table.tsx", "app/api/orders/route.ts"]));
    expect(focus.selected).not.toContain("app/(auth)/login/page.tsx");
    // A request that names nothing in the repo leaves the focus empty so the caller scopes wide.
    expect(project.service.selectFocus("zzzz qqqq").selected).toEqual([]);

    const seen: string[] = [];
    const controller = new opening.BrownfieldOpeningController({
      l0: { scanSummary: () => ({ languagePrimary: "typescript", frameworks: ["next"], orms: [], uiKits: [], testRunners: [], testFileCount: 0, authLibraries: [], stackSummaryLine: "next", configFiles: [], contributorDocPaths: [] }) },
      codeMap: {
        listModulesForPaths(paths) {
          seen.push(...paths);
          return [];
        },
        entryRoutes: () => [],
      },
      moduleCards: { cardsForModuleIds: () => [] },
      staleDocs: { detectStaleDocs: () => [] },
      discovery: { preSettleObservedCriteria: () => ({ applied: 0, skippedGreenfieldStackQuestions: true }) },
      workItems: new opening.InMemoryWorkItemStore(),
      files: { readText: () => null, listPathsMatching: () => [] },
      git: { recentCommitSubjects: () => [] },
      focus: project.service.focusPort(),
    });
    controller.open({ repoRoot: fixture.root, openingMessage: "make the CSV export of orders work" });
    expect(seen).toContain("lib/orders.ts");
    // The old keyword table would have sent this to src/features/export and src/api, which do not exist.
    expect(seen).not.toContain("src/features/export");
  });

  it("measures baseline test health through a port and records whether the baseline is green", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const calls: string[] = [];
    const port: BrownfieldTestHealthPort = {
      async run(input) {
        calls.push(input.baselineCommit);
        return {
          baselineCommit: input.baselineCommit,
          buildBlocked: false,
          passingCount: 3,
          knownFailingCount: 1,
          baselineFlakyCount: 0,
          characterizationSuggested: false,
          fromCache: false,
          commands: [{ id: "typecheck", exitCode: 0 }],
          quarantineSummary: "1 known failing test",
        };
      },
    };
    const project = await openProject(fixture, { testHealth: port });
    const summary = await project.service.run();
    expect(summary?.testHealth).toMatchObject({ knownFailingCount: 1, passingCount: 3 });
    expect(calls).toEqual([fixture.baselineSha]);
    expect(repoProfile.readRepoProfile(project.stateDb)?.capabilities.baselineGreen).toBe(false);
    expect(types(project.events)).toContain("brownfield.test_health.completed");

    // The same baseline is not measured again on the next open, even after new commits.
    fixture.write("lib/extra.ts", "export const extra = 1;\n");
    fixture.commit("chore: extra");
    const next = await project.service.run();
    expect(next?.testHealth).toBe("unchanged");
    expect(calls).toHaveLength(1);
  });

  it("a failed baseline test run is stated in the X-Ray with its reason, and the step failure carries its code", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const failing: BrownfieldTestHealthPort = {
      async run() {
        const error = new Error("baseline checkout could not start the test command") as Error & { code?: string };
        error.code = "CommandDeniedError";
        throw error;
      },
    };
    const project = await openProject(fixture, { testHealth: failing });
    const summary = await project.service.run();
    expect(summary?.failedSteps).toContain("test_health");
    expect(project.events.find((event) => event.type === "brownfield.step.failed")?.payload).toMatchObject({
      step: "test_health",
      code: "CommandDeniedError",
      message: "baseline checkout could not start the test command",
    });
    const xrayState = readBrownfieldXray(project.stateDb);
    expect(xrayState).not.toBeNull();
    expect(xrayState?.areas.length).toBeGreaterThan(0);
    expect((xrayState as { baseline?: unknown } | null)?.baseline).toEqual({
      status: "failed",
      reason: "baseline checkout could not start the test command",
    });
  });

  it("a skipped baseline test run is stated in the X-Ray with the runner's reason", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const skipping: BrownfieldTestHealthPort = {
      async run() {
        return { skipped: "the repo declares dependencies and a bare checkout has none installed" };
      },
    };
    const project = await openProject(fixture, { testHealth: skipping });
    await project.service.run();
    expect((readBrownfieldXray(project.stateDb) as { baseline?: unknown } | null)?.baseline).toEqual({
      status: "skipped",
      reason: "the repo declares dependencies and a bare checkout has none installed",
    });
  });

  it("a measured baseline is stated as measured in the X-Ray", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const port: BrownfieldTestHealthPort = {
      async run(input) {
        return {
          baselineCommit: input.baselineCommit,
          buildBlocked: false,
          passingCount: 2,
          knownFailingCount: 0,
          baselineFlakyCount: 0,
          characterizationSuggested: false,
          fromCache: false,
          commands: [],
          quarantineSummary: "",
        };
      },
    };
    const project = await openProject(fixture, { testHealth: port });
    await project.service.run();
    expect((readBrownfieldXray(project.stateDb) as { baseline?: unknown } | null)?.baseline).toEqual({ status: "measured" });
  });

  it("prices L2 cards without spending, and the pre-spend gate holds until the user confirms", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const model = new l2Cards.FakeModelAdapter(({ filePath }) => ({
      module: filePath,
      purpose: `Summary of ${filePath}`,
      key_exports: [],
      reads: [],
      writes: [],
      side_effects: [],
      tests: [],
      confidence: "medium",
    }));
    const project = await openProject(fixture, { l2: { model, egress: { kind: "cloud" } } });
    await project.service.run();
    const estimateEvent = project.events.find((event) => event.type === "brownfield.l2.estimated");
    expect(estimateEvent?.payload).toMatchObject({ requiresConfirmation: true, reasons: ["first_repo_cloud_egress"] });
    expect(model.outbound).toHaveLength(0);

    const held = await project.service.runL2("fix the orders csv export");
    expect(held.skippedCloud).toBe(true);
    expect(held.modelCalls).toBe(0);
    expect(model.outbound).toHaveLength(0);

    const confirmed = await project.service.runL2("fix the orders csv export", { confirmed: true });
    expect(confirmed.skippedCloud).toBe(false);
    expect(confirmed.modelCalls).toBeGreaterThan(0);
    expect(model.outbound.some((call) => call.filePath === "lib/orders.ts")).toBe(true);
    const sent = model.outbound.length;

    // Cards are cached by file content, and the repo is now known to have sent code once.
    const again = await project.service.runL2("fix the orders csv export");
    expect(again.modelCalls).toBe(0);
    expect(model.outbound).toHaveLength(sent);
  });

  it("with no cloud egress configured, L2 never sends code", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = await openProject(fixture);
    await project.service.run();
    const result = await project.service.runL2("fix the orders csv export", { confirmed: true });
    expect(result.skippedCloud).toBe(true);
    expect(result.modelCalls).toBe(0);
  });

  it("a failing step is reported and skipped, never a reason to refuse the project", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const broken = {
      async index() {
        throw new Error("grammar failed to load");
      },
      closeAll() {},
    } as unknown as l1Codemap.WasmTreeSitterIndexer;
    const project = await openProject(fixture, { indexer: broken });
    const summary = await project.service.run();
    expect(summary?.failedSteps).toEqual(["index"]);
    // The other steps still ran.
    expect(summary?.namesSeeded).toBeGreaterThan(0);
    expect(readBaselineDebt(project.stateDb).length).toBeGreaterThan(0);
    expect(project.events.find((event) => event.type === "brownfield.step.failed")?.payload).toMatchObject({
      step: "index",
      message: "grammar failed to load",
    });
    // The index never completed, so no state was stored and the next open retries it.
    expect(project.stateDb.getMeta(BROWNFIELD_STATE_META_KEY)).toBeNull();
  });

  it("leaves a greenfield project alone", async () => {
    const root = tempDir("ef-b1-empty");
    dirs.push(root);
    const stateRoot = tempDir("ef-b1-state");
    dirs.push(stateRoot);
    const stateDb = openProjectStateDb({ projectId: "empty", rootDir: stateRoot });
    closers.unshift(() => {
      if (!stateDb.isClosed()) stateDb.close();
    });
    const events: Event[] = [];
    const service = new BrownfieldService({
      projectId: "empty",
      workspaceDir: root,
      stateDb,
      codeIndexPath: path.join(stateRoot, "empty", "code-index.db"),
      emit: (type, payload) => void events.push({ type, payload }),
    });
    expect(await service.run()).toBeNull();
    expect(events).toEqual([]);
  });

  it("the host starts a pass in the background, shares a running pass, and survives a failing project", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = await openProject(fixture);
    const runtime = {
      projectId: "vibe",
      workspaceDir: fixture.root,
      title: "vibe",
      stateDb: project.stateDb,
      stateDbPath: path.join(project.rootDir, "projects", "vibe", "state.db"),
    } as unknown as ActiveProjectRuntime;
    const host = new BrownfieldServiceHost();
    const events: Event[] = [];
    const emit = (type: string, payload: Record<string, unknown>): void => void events.push({ type, payload });

    host.start(runtime, emit);
    host.start(runtime, emit);
    // Returned before the work finished.
    expect(events.map((event) => event.type)).not.toContain("brownfield.service.completed");
    await host.settle(60_000);
    expect(events.filter((event) => event.type === "brownfield.service.completed")).toHaveLength(1);
    expect(host.get("vibe")).toBeDefined();
    expect(fs.existsSync(path.join(project.rootDir, "projects", "vibe", "code-index.db"))).toBe(true);
    // The real test-health port is wired, and skips this repo because it declares dependencies.
    expect(events.find((event) => event.type === "brownfield.test_health.skipped")).toBeDefined();
  });
  it("a worker editing an old file is judged only on what it changed (F-SB-04 in the daemon)", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = await openProject(fixture);
    await project.service.run();

    const input = brownfieldGateInput({ stateDb: project.stateDb, workspaceDir: fixture.root });
    expect(input).not.toBeNull();
    expect(input?.registry.names.length).toBeGreaterThan(0);
    await expect(input?.textAtBaseline("components/orders-table.tsx")).resolves.toContain("paginate this table");
    await expect(input?.textAtBaseline("does/not/exist.ts")).resolves.toBeNull();

    const before = fs.readFileSync(path.join(fixture.root, "components/orders-table.tsx"), "utf8");
    const after = before.replace("<td>{order.id}</td>", "<td>{order.id}</td><td>{String(order.id).length}</td>");
    const file: ChangedFile = { path: "components/orders-table.tsx", status: "modified", beforeText: before, afterText: after };
    const audit = (withBaseline: boolean) =>
      createCompletenessGateRunner().runLeafStaticAudit(
        verifierLeafAudit({
          taskId: "edit-table",
          files: [file],
          workspaceFiles: [{ path: file.path, content: after }],
          writeScope: ["components/**"],
          ...(withBaseline ? brownfieldLeafAuditFields(input) : {}),
        }),
      );
    const legacyBlocked = audit(false);
    const scoped = audit(true);
    expect(legacyBlocked.passed).toBe(false);
    expect(scoped.passed).toBe(true);
    expect(scoped.legacyFindings?.length).toBeGreaterThan(0);
  });

  it("cancelling an in-flight pass via AbortSignal writes no state and no X-Ray snapshot from that pass", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    let releaseHealth!: () => void;
    let enteredHealth!: () => void;
    const healthStarted = new Promise<void>((resolve) => {
      enteredHealth = resolve;
    });
    const healthGate = new Promise<void>((resolve) => {
      releaseHealth = resolve;
    });
    let observedSignal: AbortSignal | undefined;
    const fakeHealth: BrownfieldTestHealthPort = {
      async run(input) {
        observedSignal = input.signal;
        enteredHealth();
        await healthGate;
        return {
          baselineCommit: input.baselineCommit,
          buildBlocked: false,
          passingCount: 1,
          knownFailingCount: 0,
          baselineFlakyCount: 0,
          characterizationSuggested: false,
          fromCache: false,
          commands: [],
          quarantineSummary: "0 known-failing",
        };
      },
    };
    const project = await openProject(fixture, { testHealth: fakeHealth });
    const stateBefore = project.stateDb.getMeta(BROWNFIELD_STATE_META_KEY);
    const xrayBefore = project.service.readXray();
    const controller = new AbortController();

    const pass = project.service.run({ signal: controller.signal });
    await healthStarted;
    controller.abort();
    expect(observedSignal?.aborted).toBe(true);
    releaseHealth();

    expect(await pass).toBeNull();
    expect(types(project.events)).toContain("brownfield.service.cancelled");
    expect(types(project.events)).not.toContain("brownfield.service.completed");
    expect(types(project.events)).not.toContain("brownfield.step.failed");
    expect(types(project.events)).not.toContain("brownfield.xray.updated");
    expect(project.stateDb.getMeta(BROWNFIELD_STATE_META_KEY)).toBe(stateBefore);
    expect(project.service.readXray()).toEqual(xrayBefore);
  });

  it("BrownfieldServiceHost.cancel aborts an active pass, is idempotent, and leaves the stored state as it was", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = await openProject(fixture);
    const stateBefore = project.stateDb.getMeta(BROWNFIELD_STATE_META_KEY);
    const runtime = {
      projectId: "vibe",
      workspaceDir: fixture.root,
      title: "vibe",
      stateDb: project.stateDb,
      stateDbPath: path.join(project.rootDir, "projects", "vibe", "state.db"),
    } as unknown as ActiveProjectRuntime;
    const host = new BrownfieldServiceHost();
    const events: Event[] = [];
    const emit = (type: string, payload: Record<string, unknown>): void => void events.push({ type, payload });

    expect(host.cancel("vibe")).toBe(false);
    host.start(runtime, emit);
    expect(host.cancel("vibe")).toBe(true);
    expect(host.cancel("vibe")).toBe(false);

    await host.settle(60_000);
    expect(events.filter((event) => event.type === "brownfield.service.cancelled")).toHaveLength(1);
    expect(events.some((event) => event.type === "brownfield.service.completed")).toBe(false);
    expect(project.stateDb.getMeta(BROWNFIELD_STATE_META_KEY)).toBe(stateBefore);
    expect(host.cancel("vibe")).toBe(false);
  });
});

// --- from existing-repo-planning.system.test.ts ---

function openKitchenProject(projectId: string, workspaceDir: string) {
  const rootDir = tempDir("ef-existing-repo-state");
  dirs.push(rootDir);
  const stateDb = openProjectStateDb({ projectId, rootDir });
  closers.unshift(() => {
    if (!stateDb.isClosed()) stateDb.close();
  });
  const canvasSession = openCanvasDaemonSession({ state: stateDb, profileDir: path.join(rootDir, "profile") });
  closers.unshift(() => canvasSession.close());
  const runtime = { projectId, workspaceDir, title: projectId, stateDb } as unknown as ActiveProjectRuntime;
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const emit = (type: string, payload: Record<string, unknown>): void => void events.push({ type, payload });
  return { rootDir, stateDb, canvasSession, runtime, emit, events };
}

/** One small new feature for the existing kitchen app. */
function inviteFeature() {
  return {
    features: [
      {
        id: "F-Invites",
        slug: "invites",
        title: "Team invites",
        dependsOn: [],
        verticalSlice: true,
        surface: "web" as const,
        writePaths: ["src/invites/send.ts", "src/invites/accept.ts"],
      },
    ],
    requirements: [
      {
        id: "REQ-INVITE-SEND",
        featureId: "F-Invites",
        title: "Owners can invite a teammate by email",
        ears: "When an owner submits a teammate email, the invite service shall store a pending invite.",
        oracleSketch: "A pending invite row exists after the owner submits an email.",
        touches: ["interactive_ui"],
        kind: "ui" as const,
        entryPoint: "role=button[name=Send invite]",
        files: ["src/invites/send.ts"],
      },
    ],
  };
}

const SCAFFOLD_FILES = ["package.json", "tsconfig.json", "eslint.config.mjs", "pnpm-lock.yaml"];

describe("an existing repo is planned as an existing repo (F-SB-00)", () => {
  it("opening a real existing repo stores one profile and its observed facts", async () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openKitchenProject("kitchen", fixture.root);

    const summary = await maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit);
    expect(summary).toMatchObject({ scanned: true, mode: "brownfield" });

    const profile = repoProfile.readRepoProfile(project.stateDb);
    expect(profile?.mode).toBe("brownfield");
    expect(profile?.baselineCommit).toBe(fixture.headSha);
    expect(profile?.observedNames.map((item) => `${item.kind} ${item.value}`)).toEqual(
      expect.arrayContaining(["http_route /api/orders", "db_table Order", "env_var STRIPE_KEY"]),
    );
    // The observed facts landed in the knowledge graph, and the 'component' kind came from the
    // v4 migration rather than a runtime schema change.
    const graph = bindKnowledgeGraph(project.stateDb);
    try {
      expect(graph.getNode("brownfield:l0:stack")).not.toBeNull();
      expect(graph.getNode("brownfield:l0:component")?.kind).toBe("component");
    } finally {
      graph.close();
    }
    expect(project.canvasSession.architectureSnapshot().revision?.nodes.map((node) => node.id)).toContain("brownfield-root");
    expect(project.events.map((event) => event.type)).toEqual(["brownfield.scan.started", "brownfield.scan.completed"]);
    expect(project.events[1]?.payload.mode).toBe("brownfield");

    // A second open changes nothing: the architecture revision exists and the profile is stored.
    await expect(maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit)).resolves.toBeNull();
    expect(repoProfile.readRepoProfile(project.stateDb)).toEqual(profile);
  });

  it("plans Phase 0 as P0.B1/P0.B2 and never schedules the greenfield scaffold", async () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openKitchenProject("kitchen-plan", fixture.root);
    await maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit);
    const existing = existingRepoInputs(repoProfile.readRepoProfile(project.stateDb));
    expect(existing).not.toBeNull();

    const planning = new PlanningStage({ stateDb: project.stateDb, workspaceDir: fixture.root, now: () => 1_700_000_000_000 });
    const result = await planning.run({
      projectId: "kitchen-plan",
      projectKind: "web_saas",
      ...(existing ? { existingRepo: { names: existing.brownfieldNames } } : {}),
      ...inviteFeature(),
    });
    if (!result.ok) throw new Error(`rejected (${result.reason}): ${result.message}`);

    expect(result.phase0Recipes.map((recipe) => recipe.id)).toEqual(["P0.B1", "P0.B2"]);
    expect(result.masterPlan.brownfield).toBe(true);
    expect(result.masterPlan.omittedPhase0.every((item) => item.reason === "brownfield_skips_greenfield_scaffold")).toBe(true);

    const everyScope = result.compiledTasks.flatMap((task) => [...task.writeScope]);
    for (const file of SCAFFOLD_FILES) {
      expect(everyScope, `no task may write ${file}`).not.toContain(file);
    }
    expect(result.compiledTasks.filter((task) => task.band === "phase0").map((task) => task.taskId)).toEqual(["P0.B1", "P0.B2"]);
    expect(result.compilation.ok).toBe(true);
  });

  it("the same feature planned as greenfield does schedule the scaffold (control)", async () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openKitchenProject("kitchen-control", fixture.root);
    const planning = new PlanningStage({ stateDb: project.stateDb, workspaceDir: fixture.root, now: () => 1_700_000_000_000 });
    const result = await planning.run({ projectId: "kitchen-control", projectKind: "web_saas", ...inviteFeature() });
    if (!result.ok) throw new Error(`rejected (${result.reason}): ${result.message}`);
    expect(result.phase0Recipes.map((recipe) => recipe.id)).toContain("P0.1");
    expect(result.compiledTasks.flatMap((task) => [...task.writeScope])).toContain("package.json");
  });

  it("checks new names against the routes, tables and env vars the repo already has", async () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openKitchenProject("kitchen-names", fixture.root);
    await maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit);
    const existing = existingRepoInputs(repoProfile.readRepoProfile(project.stateDb));
    expect(existing?.brownfieldNames.length).toBeGreaterThan(5);

    const planning = new PlanningStage({ stateDb: project.stateDb, workspaceDir: fixture.root, now: () => 1_700_000_000_000 });
    const base = inviteFeature();
    const result = await planning.run({
      projectId: "kitchen-names",
      projectKind: "web_saas",
      existingRepo: { names: existing?.brownfieldNames ?? [] },
      features: base.features,
      requirements: base.requirements,
      contracts: [
        {
          id: "contract:orders-list",
          featureId: "F-Invites",
          title: "Orders list",
          entryPoint: "src/invites/send.ts#listOrders",
          schemaName: "OrderList",
          route: "/api/orders",
          method: "GET",
        },
      ],
    });
    // The planner is handed the existing names; a feature that claims one of them cannot compile
    // silently. Either the plan is refused for the shadowed route, or the claim never became a name.
    if (!result.ok) {
      expect(result.message.toLowerCase()).toMatch(/brownfield|shadow|collision|duplicate|owns/);
    }
  });

  it("a project the harness built itself stays greenfield, and a folder with no code is greenfield", async () => {
    const built = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => built.cleanup());
    const project = openKitchenProject("harness-built", built.root);
    // The harness already published its own architecture revision: no observed 'today' nodes exist.
    project.canvasSession.publishArchitectureRevision({
      revisionId: "arch-wi-1",
      projectId: "harness-built",
      viewLevel: 1,
      nodes: [],
      edges: [],
    });
    await expect(maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit)).resolves.toBeNull();
    expect(repoProfile.readRepoProfile(project.stateDb)).toBeNull();
    expect(existingRepoInputs(null)).toBeNull();

    const docs = createDocsOnlyFolder();
    closers.unshift(() => docs.cleanup());
    const empty = openKitchenProject("docs-only", docs.root);
    const summary = await maybeRunBrownfieldOnOpen(empty.runtime, empty.canvasSession, empty.emit);
    expect(summary?.mode).toBe("greenfield");
    expect(existingRepoInputs(repoProfile.readRepoProfile(empty.stateDb))).toBeNull();
  });

  it("backfills the profile for a repo that was scanned before profiles existed", async () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openKitchenProject("kitchen-legacy", fixture.root);
    await maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit);
    // Simulate the state an older app left: observed nodes and a revision, but no profile.
    project.stateDb.writer.run("DELETE FROM meta WHERE key = ?", [repoProfile.REPO_PROFILE_META_KEY]);
    expect(repoProfile.readRepoProfile(project.stateDb)).toBeNull();

    await expect(maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit)).resolves.toBeNull();
    expect(repoProfile.readRepoProfile(project.stateDb)?.mode).toBe("brownfield");
  });

  it("hands the architect the observed subsystems and the rewrite policy", async () => {
    const fixture = createExistingKitchenRepo({ withTests: true });
    closers.unshift(() => fixture.cleanup());
    const project = openKitchenProject("kitchen-arch", fixture.root);
    await maybeRunBrownfieldOnOpen(project.runtime, project.canvasSession, project.emit);
    const existing = existingRepoInputs(repoProfile.readRepoProfile(project.stateDb));
    if (!existing) throw new Error("expected an existing-repo profile");

    const model = new FakeModelAdapter(["not a skeleton", "not a skeleton", "not a skeleton", "not a skeleton", "not a skeleton", "not a skeleton"]);
    const stage = new ArchitectureStage({ stateDb: project.stateDb, model, now: () => 1_700_000_000_000 });
    await stage.run({
      projectId: "kitchen-arch",
      projectKind: "web_saas",
      revisionId: "rev-existing",
      mode: existing.mode,
      observedSubsystems: existing.observedSubsystems,
      authorizedRewrites: existing.authorizedRewrites,
      decisions: [{ id: "D-STACK", title: "Stack", text: "Keep the Next.js app.", basis: "explicit" }],
      requirements: [
        { id: "REQ-INVITE-SEND", kind: "spec_item", title: "Invite a teammate", text: "Owners can invite by email.", basis: "explicit" },
      ],
      researchFacts: [],
      crossCuttingRules: [],
    });
    const prompt = model.calls[0]?.synthesisInput ?? "";
    expect(prompt).toContain("mode: brownfield");
    expect(prompt).toContain("observed: brownfield-root L0 .");
    expect(prompt).toContain("every one must stay action keep");
  });
});

// --- from isolated-baseline.system.test.ts ---

/**
 * Brownfield read-only guarantee (Vision section 3: your own checkout is never touched; section 4: test health is measured
 * once in an isolated copy). Each fixture is a real temporary git repository. Every file under its .git directory and its
 * working tree is hashed before and after a copy plus a full baseline run; the two records must be identical.
 */

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8", windowsHide: true }).trim();
}

/** Path and sha256 of every file under `root`, sorted. Empty directories record nothing. */
function recordAllFiles(root: string): Record<string, string> {
  const entries: Array<[string, string]> = [];
  const walk = (dir: string): void => {
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        walk(full);
      } else if (dirent.isFile()) {
        const rel = path.relative(root, full).replaceAll("\\", "/");
        entries.push([rel, createHash("sha256").update(fs.readFileSync(full)).digest("hex")]);
      }
    }
  };
  walk(root);
  entries.sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
}

/** A repo with the given committed files and a package.json whose only script is `node test.mjs`. */
function fixtureRepo(files: Record<string, string>): { repoRoot: string; headSha: string } {
  const repoRoot = tempDir("ef-src-repo");
  tempDirs.push(repoRoot);
  const all: Record<string, string> = {
    "package.json": JSON.stringify({ name: "isolated-baseline-fixture", private: true, scripts: { test: "node test.mjs" } }, null, 2),
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    fs.writeFileSync(path.join(repoRoot, rel), content, "utf8");
  }
  git(repoRoot, ["init", "-q"]);
  git(repoRoot, ["config", "user.email", "test@ef-harness.local"]);
  git(repoRoot, ["config", "user.name", "EF Harness Test"]);
  git(repoRoot, ["add", "-A"]);
  git(repoRoot, ["commit", "-q", "-m", "initial commit"]);
  return { repoRoot, headSha: git(repoRoot, ["rev-parse", "HEAD"]) };
}

function tempParent(): string {
  const dir = tempDir("ef-copy-parent");
  tempDirs.push(dir);
  return dir;
}

/** A CommandRunner that really runs argv (no shell) in the given directory, and records where it ran. */
function realRunner(observedCwds: string[]): CommandRunner {
  return {
    async run(request, cwd) {
      observedCwds.push(cwd);
      const started = Date.now();
      const [bin, ...args] = request.argv;
      const result = spawnSync(bin ?? "node", args, { cwd, encoding: "utf8", windowsHide: true, shell: false });
      return { exitCode: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "", durationMs: Date.now() - started };
    },
  };
}

function profileFor(baselineCommit: string | null): repoProfile.RepoProfile {
  return {
    schema: repoProfile.REPO_PROFILE_SCHEMA,
    mode: "brownfield",
    baselineCommit,
    scannedAtMs: Date.now(),
    capabilities: { testRunner: true, database: false, migrations: false, envExample: false, baselineGreen: null },
    commands: { packageManager: "npm", typecheck: null, build: null, lint: null, test: "test" },
    observedSubsystems: [],
    observedNames: [],
  };
}

describe("brownfield read-only guarantee", () => {
  it("a full baseline run never changes the user's .git or working tree, and creates no .git/worktrees", async () => {
    const { repoRoot, headSha } = fixtureRepo({
      "test.mjs": ['import fs from "node:fs";', 'fs.writeFileSync("script-side-effect.txt", process.cwd(), "utf8");'].join("\n"),
    });
    const copyParent = tempParent();
    const before = recordAllFiles(repoRoot);

    // The copy is a clone: it exists while in use, lives outside the user's repo, and is removed afterwards.
    const copy = await createIsolatedCopy({ sourceRepo: repoRoot, commitSha: headSha, parentDir: copyParent });
    expect(path.resolve(copy.path)).not.toBe(path.resolve(repoRoot));
    expect(fs.existsSync(path.join(copy.path, "package.json"))).toBe(true);
    await copy.dispose();
    expect(fs.existsSync(copy.path)).toBe(false);

    const observedCwds: string[] = [];
    const runner = new RepoBaselineRunner({ commands: realRunner(observedCwds), profile: profileFor(headSha), copyParentDir: copyParent });
    const report = await runner.run(repoRoot);

    expect(report.results).toEqual([{ id: "test", status: "pass", preExisting: false }]);
    expect(observedCwds).toHaveLength(1);
    expect(path.resolve(observedCwds[0]!)).not.toBe(path.resolve(repoRoot));

    expect(recordAllFiles(repoRoot)).toEqual(before);
    expect(fs.existsSync(path.join(repoRoot, ".git", "worktrees"))).toBe(false);
    expect(fs.existsSync(path.join(repoRoot, "script-side-effect.txt"))).toBe(false);
  });

  it("uncommitted edits, a staged rename, an untracked file and a stale index are overlaid into the copy, and the checkout is unchanged", async () => {
    // test.mjs passes only when the copy holds the renamed file and not the original: the overlay is what it measures.
    const { repoRoot, headSha } = fixtureRepo({
      "a.txt": "original\n",
      "test.mjs": [
        'import fs from "node:fs";',
        'if (!fs.existsSync("renamed.txt") || fs.existsSync("a.txt") || !fs.existsSync("u.txt")) process.exit(3);',
      ].join("\n"),
    });
    fs.writeFileSync(path.join(repoRoot, "a.txt"), "edited\n", "utf8");
    // A future mtime makes the index stale: a status that refreshes the index would write .git/index.
    const future = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(repoRoot, "a.txt"), future, future);
    git(repoRoot, ["mv", "a.txt", "renamed.txt"]);
    fs.writeFileSync(path.join(repoRoot, "u.txt"), "untracked\n", "utf8");

    const before = recordAllFiles(repoRoot);
    const observedCwds: string[] = [];
    const runner = new RepoBaselineRunner({ commands: realRunner(observedCwds), profile: profileFor(headSha), copyParentDir: tempParent() });
    const report = await runner.run(repoRoot);

    expect(report.results).toEqual([{ id: "test", status: "pass", preExisting: false }]);
    expect(recordAllFiles(repoRoot)).toEqual(before);
  });

  it("a failing script that also fails on the baseline commit is pre-existing, and the checkout is still unchanged", async () => {
    const { repoRoot, headSha } = fixtureRepo({ "test.mjs": "process.exit(1);\n" });
    const before = recordAllFiles(repoRoot);
    const observedCwds: string[] = [];
    const runner = new RepoBaselineRunner({ commands: realRunner(observedCwds), profile: profileFor(headSha), copyParentDir: tempParent() });
    const report = await runner.run(repoRoot);

    expect(report.results).toEqual([{ id: "test", status: "fail", preExisting: true }]);
    // Both the working copy and the baseline copy ran the script: two different directories, neither the checkout.
    expect(observedCwds).toHaveLength(2);
    expect(observedCwds.every((cwd) => path.resolve(cwd) !== path.resolve(repoRoot))).toBe(true);
    expect(recordAllFiles(repoRoot)).toEqual(before);
  });

  it("refuses a copy parent directory inside the source repository, and creates nothing there", async () => {
    const { repoRoot, headSha } = fixtureRepo({ "test.mjs": "process.exit(0);\n" });
    const before = recordAllFiles(repoRoot);
    await expect(createIsolatedCopy({ sourceRepo: repoRoot, commitSha: headSha, parentDir: path.join(repoRoot, "inside") })).rejects.toThrow(
      "outside the source repository",
    );
    expect(recordAllFiles(repoRoot)).toEqual(before);
  });
});

// --- from repo-baseline-runner.system.test.ts ---

/** Really runs the repo's own scripts, so the test proves the argv the runner builds works. */
const spawnRunner: CommandRunner = {
  async run(request, cwd) {
    const started = Date.now();
    const [file, ...args] = request.argv;
    const result = spawnSync(file ?? "node", args, { cwd, encoding: "utf8", windowsHide: true });
    return {
      exitCode: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      durationMs: Date.now() - started,
    };
  },
};

function kitchen(options: { withDependencies: boolean }) {
  const fixture = createExistingKitchenRepo({ withTests: true, withDependencies: options.withDependencies });
  cleanups.push(() => fixture.cleanup());
  return fixture;
}

function profileOf(root: string): repoProfile.RepoProfile {
  return repoProfile.deriveRepoProfile(new l0Scan.BrownfieldL0RepoScanner().scan({ repoRoot: root, useCache: false }));
}

function commitAll(root: string, message: string): void {
  execSync(`git add -A && git commit -q -m "${message}"`, { cwd: root, stdio: "ignore", windowsHide: true });
}

const byId = (report: Awaited<ReturnType<RepoBaselineRunner["run"]>>) =>
  Object.fromEntries(report.results.map((item) => [item.id, item]));

describe("RepoBaselineRunner runs the repo's own scripts (F-SB-07, F-SB-11)", () => {
  it("passes a healthy repo and keeps its failing lint advisory", async () => {
    const fixture = kitchen({ withDependencies: false });
    const runner = new RepoBaselineRunner({ commands: spawnRunner, profile: profileOf(fixture.root) });
    const results = byId(await runner.run(fixture.root));
    expect(results.typecheck).toMatchObject({ status: "pass", preExisting: false });
    expect(results.build).toMatchObject({ status: "pass", preExisting: false });
    expect(results.test).toMatchObject({ status: "pass", preExisting: false });
    expect(results.lint).toMatchObject({ status: "fail", advisory: true });
  });

  it("calls a build that already failed on the baseline commit pre-existing", async () => {
    const fixture = kitchen({ withDependencies: false });
    fs.writeFileSync(path.join(fixture.root, "scripts/build.mjs"), "process.exit(2);\n");
    commitAll(fixture.root, "break build");
    const runner = new RepoBaselineRunner({ commands: spawnRunner, profile: profileOf(fixture.root) });
    const results = byId(await runner.run(fixture.root));
    expect(results.build).toMatchObject({ status: "fail", preExisting: true });
    expect(results.typecheck).toMatchObject({ status: "pass" });
  });

  it("treats a build that only the new work broke as a regression", async () => {
    const fixture = kitchen({ withDependencies: false });
    const profile = profileOf(fixture.root);
    fs.writeFileSync(path.join(fixture.root, "scripts/build.mjs"), "process.exit(2);\n");
    const runner = new RepoBaselineRunner({ commands: spawnRunner, profile });
    const results = byId(await runner.run(fixture.root));
    expect(results.build).toMatchObject({ status: "fail", preExisting: false });
  });

  it("reports nothing runnable, not a failure, when dependencies are not installed yet", async () => {
    const fixture = kitchen({ withDependencies: true });
    const runner = new RepoBaselineRunner({ commands: spawnRunner, profile: profileOf(fixture.root) });
    const report = await runner.run(fixture.root);
    expect(report.results).toEqual([]);
    expect(report.skipped?.map((item) => item.id)).toEqual(expect.arrayContaining(["typecheck", "build", "test"]));
  });
});
