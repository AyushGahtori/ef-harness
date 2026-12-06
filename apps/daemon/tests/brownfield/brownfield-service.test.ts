import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCompletenessGateRunner, type ChangedFile } from "@ef-harness/completeness-gate";
import { verifierLeafAudit } from "@ef-harness/verifier";
import { afterEach, describe, expect, it } from "vitest";
import { l1Codemap, l2Cards, opening, repoProfile } from "@ef-harness/brownfield";
import { bindNameRegistry, openProjectStateDb } from "@ef-harness/db";
import { maybeRunBrownfieldOnOpen } from "../../src/bootstrap/m5-wiring.js";
import { brownfieldGateInput, brownfieldLeafAuditFields } from "../../src/brownfield/brownfield-gate-input.js";
import { readBaselineDebt } from "../../src/brownfield/baseline-debt.js";
import type { BrownfieldTestHealthPort } from "../../src/brownfield/baseline-test-health.js";
import { BrownfieldServiceHost } from "../../src/brownfield/brownfield-service-host.js";
import {
  BROWNFIELD_CONVENTIONS_META_KEY,
  BROWNFIELD_STATE_META_KEY,
  BrownfieldService,
} from "../../src/brownfield/brownfield-service.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";
import {
  createSemiBuiltVibeApp,
  type SemiBuiltVibeAppFixture,
} from "../../../../packages/brownfield/tests/helpers/semi-built-vibe-app-fixture.js";

const closers: Array<() => Promise<void> | void> = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

type Event = { type: string; payload: Record<string, unknown> };

function openProject(fixture: SemiBuiltVibeAppFixture, extra: Partial<ConstructorParameters<typeof BrownfieldService>[0]> = {}) {
  const projectId = "vibe";
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-b1-state-"));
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
  maybeRunBrownfieldOnOpen(runtime, canvasSession, emit);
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
    const project = openProject(fixture);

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
    const project = openProject(fixture);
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
    const project = openProject(fixture);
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
    const project = openProject(fixture);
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
    const project = openProject(fixture);
    await project.service.run();
    expect((await project.service.run())?.rescan).toBe("unchanged");
    const forced = await project.service.run({ force: true });
    expect(forced?.rescan).toBe("full");
    expect(forced?.indexedFiles).toBeGreaterThan(5);
  });

  it("notices uncommitted edits and untracked files on open", async () => {
    const fixture = createSemiBuiltVibeApp();
    closers.unshift(() => fixture.cleanup());
    const project = openProject(fixture);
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
    const project = openProject(fixture);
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
    const project = openProject(fixture, { testHealth: port });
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
    const project = openProject(fixture, { l2: { model, egress: { kind: "cloud" } } });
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
    const project = openProject(fixture);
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
    const project = openProject(fixture, { indexer: broken });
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
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-b1-empty-"));
    dirs.push(root);
    const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ef-b1-state-"));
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
    const project = openProject(fixture);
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
    const project = openProject(fixture);
    await project.service.run();

    const input = brownfieldGateInput({ stateDb: project.stateDb, workspaceDir: fixture.root });
    expect(input).not.toBeNull();
    expect(input?.registry.names.length).toBeGreaterThan(0);
    expect(input?.textAtBaseline("components/orders-table.tsx")).toContain("paginate this table");
    expect(input?.textAtBaseline("does/not/exist.ts")).toBeNull();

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
});
