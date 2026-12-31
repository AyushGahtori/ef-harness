// covers: AREA-AUDIT — W2.1 verification_cache, React hydration hard-fail gate, clean-context Feature Spec Critic
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { problemsOnPage } from "../../src/execution/browser-check.js";
import { parseSpecCriticVerdict, runFeatureSpecCritic } from "../../src/execution/feature-spec-critic.js";
import { createPlaywrightBrowserPort, isHydrationConsoleError, type AuditBrowser } from "../../src/execution/playwright-browser-port.js";
import { readVerificationCache, writeVerificationCache } from "../../src/execution/verification-cache.js";
import { recordWorkerAssumption } from "../../src/execution/worker-tools.js";

const dir = mkdtempSync(path.join(tmpdir(), "ef-w21-"));
let opened: ReturnType<typeof openHarnessDatabases>;

beforeAll(() => {
  opened = openHarnessDatabases(globalDatabasePath(dir), stateDatabasePath(dir), "test");
  const db = opened.project;
  db.writer
    .prepare("INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('cs1', 1, 'planner', 'planner', 1, 'seed')")
    .run([]);
  const node = (id: string, kind: string, title: string, body: string, fields: object) =>
    db.writer
      .prepare(
        `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, ?, 1, ?, ?, ?, ?, 'active', 'cs1', 1, 1)`,
      )
      .run([id, kind, id, title, body, JSON.stringify(fields)]);
  node("DEC-PAY", "decision", "Zero online payments", "No online payments and no Stripe integration; pickup in person only.", {
    basis: "explicit",
    feature: "F-Orders",
  });
  node("DEC-DEL", "decision", "Soft delete archiving", "Use soft-delete with archived_at and 30-day restore; never hard delete products.", {
    basis: "explicit",
    feature: "F-Catalog",
  });
  recordWorkerAssumption(db, {
    taskId: "T-ORD-1",
    feature: "F-Orders",
    topic: "order badge color",
    assumption: "Use amber badge for pending pickup orders",
    impact: "low",
    kbQuery: "badge color",
    now: 500,
  });
});

afterAll(() => {
  opened.broker.close();
  opened.project.close();
  opened.telemetry.close();
  opened.readers.closeAll();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Windows SQLite handle release
  }
});

function hydrationBrowser(consoleLine: string, type: "error" | "warning" = "error"): AuditBrowser {
  return {
    async newContext() {
      return {
        async newPage() {
          const handlers: Record<string, ((arg: unknown) => void)[]> = {};
          return {
            on(event: string, fn: (arg: unknown) => void) {
              (handlers[event] ??= []).push(fn);
            },
            async goto() {
              for (const fn of handlers.console ?? []) fn({ type: () => type, text: () => consoleLine });
              return { status: () => 200 };
            },
            async waitForLoadState() {
              return undefined;
            },
            async evaluate<T>() {
              return { brokenImages: [], horizontalOverflow: false, axeViolations: [] } as unknown as T;
            },
            async screenshot() {
              return undefined;
            },
          } as never;
        },
        async close() {
          return undefined;
        },
      };
    },
    async close() {
      return undefined;
    },
  };
}

describe("W2.1 verification_cache, hydration gate, and feature spec critic", () => {
  it("persists and reads deterministic (tree_sha, check_kind) verification cache entries", () => {
    expect(readVerificationCache(opened.project, "sha-tree-1", "tsc")).toBeNull();
    expect(
      writeVerificationCache(opened.project, {
        treeSha: "sha-tree-1",
        checkKind: "tsc",
        passed: true,
        summary: "0 errors",
        payload: { filesChecked: 42 },
        now: 1234,
      }),
    ).toBe(true);
    const hit = readVerificationCache(opened.project, "sha-tree-1", "tsc");
    expect(hit).toEqual({
      treeSha: "sha-tree-1",
      checkKind: "tsc",
      passed: true,
      summary: "0 errors",
      payload: { filesChecked: 42 },
      createdAt: 1234,
    });
  });

  it("hard-fails React/Next.js hydration mismatches even when prefixed with Warning:", async () => {
    expect(isHydrationConsoleError("Warning: Text content did not match. Server: '€14,90' Client: '$14.90'")).toBe(true);
    expect(isHydrationConsoleError("Hydration failed because the server rendered HTML didn't match the client.")).toBe(true);
    expect(isHydrationConsoleError("There was an error while hydrating. Because the error happened outside of a Suspense boundary")).toBe(true);
    expect(isHydrationConsoleError("Warning: ReactDOM.render is deprecated")).toBe(false);

    const browser = hydrationBrowser("Warning: Text content did not match. Server: '€14,90' Client: '$14.90'", "error");
    const port = createPlaywrightBrowserPort({ screenshotDir: path.join(dir, "shots"), launch: async () => browser });
    const inspected = await port.inspect({ url: "http://127.0.0.1:3000/catalog", viewport: { width: 1280, height: 800 } });
    expect(inspected.consoleErrors.some((msg) => /React hydration mismatch/i.test(msg))).toBe(true);

    const pageProblems = await problemsOnPage(
      hydrationBrowser("Hydration failed because the initial UI does not match what was rendered on the server."),
      "http://127.0.0.1:3000",
      "/catalog",
      [],
      { requests: false },
    );
    expect(pageProblems.some((msg) => /React hydration mismatch/i.test(msg))).toBe(true);
  });

  it("feature spec critic catches deterministic explicit-decision violations and discards uncited nits", async () => {
    const parsed = parseSpecCriticVerdict(
      {
        violations: [
          {
            recordId: "DEC-PAY",
            severity: "blocker",
            filePath: "src/app/api/orders/route.ts",
            summary: "Calls Stripe API despite no-payments rule",
            evidence: "stripe.checkout.sessions.create",
          },
          {
            recordId: "HALLUCINATED-999",
            severity: "blocker",
            filePath: "src/app/orders/page.tsx",
            summary: "Prefer prettier spacing",
            evidence: "line 4",
          },
          {
            recordId: "DEC-PAY",
            severity: "warning",
            filePath: "",
            summary: "Missing filePath should be discarded",
            evidence: "none",
          },
        ],
      },
      new Set(["DEC-PAY"]),
    );
    expect(parsed.violations).toHaveLength(1);
    expect(parsed.discardedCount).toBe(2);

    const res = await runFeatureSpecCritic({
      stateDb: opened.project,
      featureId: "F-Orders",
      changedFiles: ["src/app/api/orders/route.ts"],
      diffText: `+import Stripe from "stripe";\n+export async function POST() { return Response.json({ ok: true }); }\n`,
      evaluateModel: async () => ({
        violations: [
          { recordId: "BOGUS", severity: "blocker", filePath: "a.ts", summary: "nit", evidence: "x" },
        ],
      }),
    });
    expect(res.ok).toBe(false);
    expect(res.discardedUncitedCount).toBe(1);
    expect(res.citedViolations.some((v) => v.recordId === "DEC-PAY")).toBe(true);
    expect(res.checkedAssumptionIds.length).toBeGreaterThanOrEqual(1);
  });
});
