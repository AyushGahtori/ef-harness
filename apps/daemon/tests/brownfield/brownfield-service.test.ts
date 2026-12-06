import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { l1Codemap, l2Cards, opening, repoProfile } from "@ef-harness/brownfield";
import { bindNameRegistry, openProjectStateDb } from "@ef-harness/db";
import { maybeRunBrownfieldOnOpen } from "../../src/bootstrap/m5-wiring.js";
import { readBaselineDebt } from "../../src/brownfield/baseline-debt.js";
import type { BrownfieldTestHealthPort } from "../../src/brownfield/baseline-test-health.js";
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
    expect(map.searchSymbols("exportOrdersCsv").map((hit) => hit.path)).toContain("lib/orders.ts");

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
});
