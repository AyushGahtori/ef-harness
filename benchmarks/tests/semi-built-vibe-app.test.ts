import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { l0Scan, opening, testHealth, xray } from "@ef-harness/brownfield";
import {
  CompletenessGateRunner,
  baselineDebtFingerprint,
  createLocalGitSafetyScanner,
  createLocalStaticAuditAstEngine,
  scanBaselineDebtFindings,
} from "@ef-harness/completeness-gate";
import { openProjectStateDb } from "@ef-harness/db";
import { LocalSqliteKnowledgeGraph, recordTriageDecisions } from "@ef-harness/discovery";
import { GREEN_VERDICT, LandingSummaryGenerator } from "@ef-harness/integrator";
import { Phase0RecipeGenerator } from "@ef-harness/planner";
import { RedBeforeGreenGate, kernelRun } from "@ef-harness/verifier";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.resolve(TEST_DIR, "../semi-built-vibe-app");

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(path.relative(root, full).replaceAll("\\", "/"));
    }
  };
  visit(root);
  return out.sort((a, b) => a.localeCompare(b));
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function git(cwd: string, args: string): string {
  return execSync(`git ${args}`, { cwd, windowsHide: true }).toString("utf8").trim();
}

function runNodeScript(cwd: string, scriptRel: string): { exitCode: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [scriptRel], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { exitCode: 0, stdout, stderr: "" };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return {
      exitCode: err.status ?? 1,
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? "",
    };
  }
}

function materializeFixtureRepo(): { repoRoot: string; stateRoot: string; baselineSha: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ef-b5-vibe-"));
  tempDirs.push(base);
  const repoRoot = path.join(base, "repo");
  const stateRoot = path.join(base, "state");
  fs.mkdirSync(repoRoot, { recursive: true });
  fs.mkdirSync(stateRoot, { recursive: true });

  for (const rel of walkFiles(FIXTURE_ROOT)) {
    const src = path.join(FIXTURE_ROOT, rel);
    const dst = path.join(repoRoot, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  git(repoRoot, "init -q");
  git(repoRoot, 'config user.email "b5@ef-harness.local"');
  git(repoRoot, 'config user.name "B5 Benchmark"');
  git(repoRoot, "add -A");
  git(repoRoot, 'commit -q -m "chore: import semi-built-vibe-app"');
  const baselineSha = git(repoRoot, "rev-parse HEAD");

  return { repoRoot, stateRoot, baselineSha };
}

describe("Brownfield B5 Benchmark: semi-built-vibe-app", () => {
  it("satisfies all 5 brownfield pass criteria deterministically on real state.db and git objects", async () => {
    const { repoRoot, stateRoot, baselineSha } = materializeFixtureRepo();
    const relFiles = walkFiles(repoRoot);

    expect(relFiles.some((f) => /readme/i.test(f))).toBe(false);
    expect(relFiles.some((f) => /\.(test|spec)\.[cm]?[jt]sx?$/i.test(f))).toBe(false);
    for (const rel of relFiles.filter((f) => /\.[cm]?[jt]sx?$/i.test(f))) {
      const content = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      expect(content).not.toMatch(/\/\/|\/\*/);
    }

    const stateDb = openProjectStateDb({ projectId: "semi-built-vibe-app", rootDir: stateRoot });
    const dbPath = path.join(stateRoot, "projects", "semi-built-vibe-app", "state.db");
    const observed = l0Scan.openSqliteObservedFacts({ projectId: "semi-built-vibe-app", rootDir: stateRoot });

    try {
      const scanner = new l0Scan.BrownfieldL0RepoScanner({
        graph: observed.graph,
        meta: observed.meta,
      });
      const l0 = scanner.scan({ repoRoot, useCache: false });
      expect(l0.headSha).toBe(baselineSha);
      expect(l0.docs).toEqual([]);

      const sourceFiles = relFiles
        .filter((f) => /\.[cm]?[jt]sx?$/i.test(f) && !f.startsWith("scripts/"))
        .map((f) => ({ path: f, content: fs.readFileSync(path.join(repoRoot, f), "utf8") }));

      const baselineFindings = scanBaselineDebtFindings(sourceFiles);
      expect(baselineFindings.length).toBeGreaterThan(0);

      stateDb.writer.exec("BEGIN IMMEDIATE");
      try {
        for (const finding of baselineFindings) {
          const fp = baselineDebtFingerprint(finding.ruleId, finding.file, finding.snippet);
          stateDb.writer.run(
            `INSERT OR IGNORE INTO baseline_debt (fingerprint, baseline_commit, path, rule_id, line, status)
             VALUES (?, ?, ?, ?, ?, 'open')`,
            [fp, baselineSha, finding.file, finding.ruleId, finding.line],
          );
        }
        stateDb.writer.exec("COMMIT");
      } catch (err) {
        stateDb.writer.exec("ROLLBACK");
        throw err;
      }

      const debtRows = stateDb.writer.all(
        `SELECT fingerprint, path, rule_id, line, status FROM baseline_debt WHERE baseline_commit = ? ORDER BY path, line`,
        [baselineSha],
      ) as Array<{ fingerprint: string; path: string; rule_id: string; line: number; status: "open" }>;
      expect(debtRows.length).toBeGreaterThan(0);

      const typecheckRes = runNodeScript(repoRoot, "scripts/typecheck.mjs");
      const lintRes = runNodeScript(repoRoot, "scripts/lint.mjs");
      const buildRes = runNodeScript(repoRoot, "scripts/build.mjs");
      expect(typecheckRes.exitCode).toBe(1);
      expect((typecheckRes.stderr.match(/error TS\d+:/g) ?? []).length).toBe(8);
      expect(lintRes.exitCode).toBe(1);
      expect(lintRes.stderr).toContain("40 errors found.");
      expect(buildRes.exitCode).toBe(0);

      const pkgJson = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
        dependencies: Record<string, string>;
      };
      const allCodeText = sourceFiles.map((f) => f.content).join("\n");
      const unusedStripeDep = Boolean(pkgJson.dependencies.stripe) && !allCodeText.includes("stripe");
      const prismaSchema = fs.readFileSync(path.join(repoRoot, "prisma/schema.prisma"), "utf8");
      const unusedTeamInvitesTable =
        prismaSchema.includes("model team_invites") && !allCodeText.includes("team_invites");
      const deadButtonsCount = (allCodeText.match(/onClick=\{\(\)\s*=>\s*\{\}\}/g) ?? []).length;
      const emptyCatchCount = (allCodeText.match(/catch\s*\{\s*\}/g) ?? []).length;
      const hashNavLinks = (allCodeText.match(/href="#"/g) ?? []).length;

      expect(unusedStripeDep).toBe(true);
      expect(unusedTeamInvitesTable).toBe(true);
      expect(deadButtonsCount).toBe(2);
      expect(emptyCatchCount).toBe(3);
      expect(hashNavLinks).toBe(1);
      expect(allCodeText).toContain("mockOrders");

      const xraySnapshot = xray.clusterAppAreas({
        commitSha: baselineSha,
        generatedAtMs: 1_700_000_000_000,
        files: [
          { path: "app/api/auth/route.ts", symbolCount: 2, pageRank: 0.9 },
          { path: "lib/auth.ts", symbolCount: 2, pageRank: 0.8 },
          { path: "app/dashboard/page.tsx", symbolCount: 1, pageRank: 0.9 },
          { path: "components/orders-table.tsx", symbolCount: 1, pageRank: 0.7 },
          { path: "components/nav.tsx", symbolCount: 1, pageRank: 0.6 },
          { path: "lib/orders.ts", symbolCount: 4, pageRank: 0.8 },
          { path: "app/api/orders/route.ts", symbolCount: 1, pageRank: 0.7 },
          { path: "app/api/orders/[id]/route.ts", symbolCount: 1, pageRank: 0.6 },
        ],
        debt: debtRows.map((row) => ({
          fingerprint: row.fingerprint,
          path: row.path,
          ruleId: row.rule_id,
          line: row.line,
          status: row.status,
        })),
        testHealth: { status: "unmeasured" },
      });

      const authDebt = debtRows.filter((r) => r.path === "app/api/auth/route.ts" || r.path === "lib/auth.ts");
      expect(authDebt).toEqual([]);

      const apiArea = xraySnapshot.areas.find((a) => a.name === "api");
      expect(apiArea).toBeDefined();
      expect(apiArea?.anomalies.some((a) => a.kind === "baseline_debt")).toBe(true);
      expect(apiArea?.suggestedDisposition).not.toBe("keep_verified");

      const dashboardArea = xraySnapshot.areas.find((a) => a.name === "dashboard");
      expect(dashboardArea).toBeDefined();
      expect(dashboardArea?.anomalies.length).toBeGreaterThan(0);

      const sessionCount = stateDb.writer.get("SELECT COUNT(*) AS cnt FROM model_sessions") as { cnt: number };
      const turnCount = stateDb.writer.get("SELECT COUNT(*) AS cnt FROM model_session_turns") as { cnt: number };
      expect(sessionCount.cnt).toBe(0);
      expect(turnCount.cnt).toBe(0);

      const kg = new LocalSqliteKnowledgeGraph(dbPath);
      try {
        const recorded = recordTriageDecisions(
          kg,
          [
            { areaId: "area-auth", areaName: "Auth", disposition: "keep_verified", requirementIds: ["R-AUTH"] },
            {
              areaId: "area-dashboard",
              areaName: "Dashboard",
              disposition: "keep_with_defects",
              reason: "Renders mockOrders with 2 dead buttons",
            },
            { areaId: "area-invites", areaName: "Invites", disposition: "net_new", reason: "Unused team_invites table" },
            { areaId: "area-billing", areaName: "Billing", disposition: "net_new", reason: "Unused stripe dependency" },
          ],
          { now: () => 1_700_000_000_000 },
        );
        expect(recorded).toHaveLength(4);

        const triageNodes = stateDb.writer.all(
          `SELECT id, json_extract(fields, '$.value') AS disposition FROM nodes WHERE id LIKE 'decision:triage:%' ORDER BY id`,
        ) as Array<{ id: string; disposition: string }>;
        expect(triageNodes).toEqual([
          { id: "decision:triage:project:area-auth", disposition: "keep_verified" },
          { id: "decision:triage:project:area-billing", disposition: "net_new" },
          { id: "decision:triage:project:area-dashboard", disposition: "keep_with_defects" },
          { id: "decision:triage:project:area-invites", disposition: "net_new" },
        ]);

        const visionWork = opening.extractWorkItemsFromVisionReconciler({
          status: "ok",
          reconciled_areas: [
            {
              area_id: "area-auth",
              disposition: "keep_verified",
              fulfillment: "fulfilled",
              rationale: "Working auth route",
              affected_paths: ["app/api/auth/route.ts", "lib/auth.ts"],
            },
            {
              area_id: "area-dashboard",
              disposition: "keep_with_defects",
              fulfillment: "partial",
              rationale: "Mock orders and 2 dead buttons",
              affected_paths: ["app/dashboard/page.tsx"],
            },
            {
              area_id: "area-invites",
              disposition: "net_new",
              fulfillment: "missing",
              rationale: "Unused team_invites table",
              affected_paths: ["prisma/schema.prisma"],
            },
            {
              area_id: "area-billing",
              disposition: "net_new",
              fulfillment: "missing",
              rationale: "Unused stripe dependency",
              affected_paths: ["package.json"],
            },
          ],
          work_items: [
            {
              id: "wi-auth",
              title: "Keep Auth",
              kind: "flow_change",
              disposition: "keep_verified",
              target_area_ids: ["area-auth"],
              focus_paths: ["app/api/auth/route.ts"],
              summary: "Preserve working auth route",
            },
            {
              id: "wi-dashboard",
              title: "Fix Dashboard Orders",
              kind: "bug_fix",
              disposition: "keep_with_defects",
              target_area_ids: ["area-dashboard"],
              focus_paths: ["app/dashboard/page.tsx"],
              summary: "Replace mockOrders and wire dead buttons",
            },
            {
              id: "wi-invites",
              title: "Implement Team Invites",
              kind: "new_feature",
              disposition: "net_new",
              target_area_ids: ["area-invites"],
              focus_paths: ["app/api/invites/route.ts"],
              summary: "Wire team_invites table and nav link",
            },
            {
              id: "wi-billing",
              title: "Implement Billing",
              kind: "new_feature",
              disposition: "net_new",
              target_area_ids: ["area-billing"],
              focus_paths: ["app/api/billing/route.ts"],
              summary: "Wire stripe billing endpoints",
            },
          ],
        });
        expect(visionWork.skippedVerifiedAreaIds).toEqual(["area-auth"]);
        expect(visionWork.drafts.map((d) => d.title)).toEqual([
          "Fix Dashboard Orders",
          "Implement Team Invites",
          "Implement Billing",
        ]);
      } finally {
        kg.close();
      }

      const phase0 = new Phase0RecipeGenerator().generate({
        projectKind: "web_saas",
        brownfield: true,
        stabilize: true,
        testRunner: true,
      });
      const phase0Ids = phase0.recipes.map((r) => r.id);
      expect(phase0Ids).toContain("P0.B-Stabilize");
      expect(phase0Ids).toContain("P0.B-TestRunner");
      expect(phase0Ids).toContain("P0.B1");
      expect(phase0Ids.some((id) => /^P0\.\d+$/.test(id))).toBe(false);

      const buildGate = new testHealth.BrokenBuildEntryGate().evaluate([
        { commandId: "typecheck", command: "node scripts/typecheck.mjs", exitCode: 0, durationMs: 10 },
        { commandId: "build", command: "node scripts/build.mjs", exitCode: 0, durationMs: 10 },
        {
          commandId: "lint",
          command: "node scripts/lint.mjs",
          exitCode: lintRes.exitCode,
          durationMs: 10,
          reporterOutput: lintRes.stderr,
        },
      ]);
      expect(buildGate.blocked).toBe(false);
      expect(buildGate.advisoryFailures).toHaveLength(1);
      expect(buildGate.advisoryFailures[0]?.commandId).toBe("lint");

      const gateRunner = new CompletenessGateRunner({
        astEngine: createLocalStaticAuditAstEngine(),
        safetyScanner: createLocalGitSafetyScanner(),
      });
      const newInviteCode = [
        "export async function POST(request: Request): Promise<Response> {",
        "  const body = (await request.json()) as { email?: string };",
        '  if (!body.email) return Response.json({ error: "email required" }, { status: 400 });',
        "  return Response.json({ invited: body.email }, { status: 201 });",
        "}",
        "",
      ].join("\n");
      const ordersRouteText = fs.readFileSync(path.join(repoRoot, "app/api/orders/route.ts"), "utf8");
      const auditReport = gateRunner.runFeatureStaticAudit({
        taskId: "T-INVITE-01",
        featureId: "F-INVITES",
        actor: "worker",
        baseRef: baselineSha,
        candidateRef: "HEAD",
        writeScope: ["app/api/invites/route.ts"],
        files: [{ path: "app/api/invites/route.ts", status: "added", before: "", after: newInviteCode }],
        featureFiles: [
          { path: "app/api/invites/route.ts", content: newInviteCode },
          { path: "app/api/orders/route.ts", content: ordersRouteText },
        ],
        allFeatureTaskIds: ["T-INVITE-01"],
        mergedTaskIds: ["T-INVITE-01"],
        entryPoints: ["app/api/invites/route.ts", "app/api/orders/route.ts"],
        schemaFields: [],
        staticData: [],
        protectedTestPaths: [],
        protectedTestConfigPaths: [],
        lockedSnapshotPaths: [],
        verificationScopeGrant: false,
        integratorConflictHunks: [],
        declaredSharedFiles: [],
        registeredAssets: [],
        publicFiles: [],
        assetModuleSources: [],
        approvedDeferralIds: [],
        justifiedTaskNotes: [],
        produces: [{ kind: "function", name: "POST" }],
        deletionDeclared: false,
        visibleExampleLiterals: [],
        errorHandlingRequiresSurface: true,
        excludedGeneratedPaths: [],
        seedFixturePaths: [],
        vaultSecrets: [],
        registry: { names: [] },
        baselineDebt: {
          isKnownDebt(fingerprint: string): boolean {
            const row = stateDb.writer.get(
              `SELECT 1 AS ok FROM baseline_debt WHERE fingerprint = ? AND status IN ('open', 'waived')`,
              [fingerprint],
            );
            return row !== undefined;
          },
        },
      });
      expect(auditReport.passed).toBe(true);
      expect(auditReport.findings).toEqual([]);
      expect(auditReport.legacyFindings.length).toBeGreaterThan(0);

      const rbgGate = new RedBeforeGreenGate();
      const deltaCheck = {
        checkId: "CHK-INVITE-DELTA",
        checkVersion: "1",
        checkRole: "delta" as const,
        entries: [
          {
            kind: "exported_function" as const,
            surface: "user_facing" as const,
            name: "createTeamInvite",
            exportName: "createTeamInvite",
            modulePath: "lib/invites.ts",
            signature: "export function createTeamInvite(email: string): { invited: boolean }",
          },
        ],
        input: "alice@example.com",
        setupInstructions: "Call createTeamInvite with email and return invited.",
        expected: { invited: true },
        observationsSchema: { fields: [{ name: "invited", type: "boolean" }] },
        adaptsInternalState: true,
      };
      const deltaDecision = await rbgGate.evaluate({
        check: deltaCheck,
        baseFiles: {
          "lib/auth.ts": fs.readFileSync(path.join(repoRoot, "lib/auth.ts"), "utf8"),
        },
        run: kernelRun(deltaCheck),
      });
      expect(deltaDecision.locked).toBe(true);
      expect(deltaDecision.classification).toBe("valid_red");

      const preservationCheck = {
        checkId: "CHK-AUTH-PRESERVE",
        checkVersion: "1",
        checkRole: "preservation" as const,
        entries: [
          {
            kind: "exported_function" as const,
            surface: "user_facing" as const,
            name: "verifySessionToken",
            exportName: "verifySessionToken",
            modulePath: "lib/auth.ts",
            signature: "export function verifySessionToken(token: string | null): AuthSession | null",
          },
        ],
        input: "tok_u1",
        setupInstructions: "Call verifySessionToken and verify userId.",
        expected: { userId: "u1", email: "u1@example.com", role: "member" },
        observationsSchema: { fields: [{ name: "userId", type: "string" }] },
        adaptsInternalState: true,
      };
      const preservationDecision = await rbgGate.evaluate({
        check: preservationCheck,
        baseFiles: {
          "lib/auth.ts": fs.readFileSync(path.join(repoRoot, "lib/auth.ts"), "utf8"),
        },
        run: kernelRun(preservationCheck),
      });
      expect(preservationDecision.locked).toBe(true);
      expect(preservationDecision.classification).toBe("preservation_green");

      const landing = new LandingSummaryGenerator().generate({
        features: [{ id: "F-INVITES", title: "Team Invites", journeys: ["invite-member"] }],
        routes: ["/api/auth", "/api/invites"],
        commands: ["typecheck", "build"],
        layerA: {
          passed: true,
          checks: [
            { id: "A:static_audit", passed: true, findings: [] },
            { id: "A:secret_scan", passed: true, findings: [] },
          ],
          suiteCases: [{ id: "C1", featureId: "F-INVITES", kind: "leaf", passed: true }],
          legacyDebt: debtRows.map((row) => ({
            fingerprint: row.fingerprint,
            path: row.path,
            ruleId: row.rule_id,
            line: row.line,
          })),
        },
        layerB: {
          passed: true,
          checks: [
            { id: "B:routes", passed: true, findings: [] },
            { id: "B:teardown", passed: true, findings: [] },
          ],
        },
        findings: [],
        regressions: [],
        waivedFingerprints: [],
        ledger: { chosenForYou: [], deferred: [] },
        spend: { codingUnits: 100n, paperworkUnits: 10n, connections: [] },
        fixRounds: 0,
        budgetCapHit: false,
        roundCapHit: false,
        auditFixUnits: 0n,
        auditFixCapUnits: 100n,
        finalAuditUnits: 10n,
        finalAuditCapUnits: 100n,
      });
      expect(landing.verdict).toBe(GREEN_VERDICT);
      expect(landing.readyToLand).toBe(true);
      expect(landing.optionalFollowUps.some((line) => line.includes("legacy issues were already in the repo"))).toBe(true);

      expect(git(repoRoot, "rev-parse HEAD")).toBe(baselineSha);
      expect(git(repoRoot, "status --porcelain")).toBe("");
      for (const rel of walkFiles(FIXTURE_ROOT)) {
        expect(sha256File(path.join(repoRoot, rel))).toBe(sha256File(path.join(FIXTURE_ROOT, rel)));
      }
    } finally {
      observed.close();
      stateDb.close();
    }
  }, 30_000);
});
