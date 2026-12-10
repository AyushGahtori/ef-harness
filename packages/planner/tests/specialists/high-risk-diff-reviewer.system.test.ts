// covers: AREA-PLAN — binds the budget ledger and wires HighRiskDiffReviewer into the sequential runner
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createCompletenessGateRunner } from "@ef-harness/completeness-gate";
import { bindBudgetLedger } from "@ef-harness/db";
import { SequentialBuildRunner } from "../../src/sequential-runner/runner.js";
import { FakeModelAdapter } from "../../src/specialists/fake-model.js";
import { HighRiskDiffReviewer } from "../../src/specialists/high-risk-diff-reviewer.js";
import { bindBudgetLedgerReviewEnvelope, bindCompletenessGate } from "../../src/specialists/ports.js";
import { SpecialistStateDb } from "../../src/specialists/state-db.js";
import type { HighRiskReviewRequest, ModelRosterEntry } from "../../src/specialists/types.js";
import { fakeLab, feature, passingChecks, passingSmoke, task, writingWorker, type Lab } from "../sequential-runner/helpers.js";
import { discardPlannerStateTemplate, warmPlannerStateTemplate } from "../support/planner-state-template.js";

const ROSTER: readonly ModelRosterEntry[] = [
  { family: "openai", vision: false, level: "Senior" },
  { family: "anthropic", vision: true, level: "Senior" },
];

const IDOR_DIFF = [
  "diff --git a/src/orders.ts b/src/orders.ts",
  "index 1111111..2222222 100644",
  "--- a/src/orders.ts",
  "+++ b/src/orders.ts",
  "@@ -10,4 +10,6 @@",
  "   if (!req.user) {",
  "     return res.status(401);",
  "   }",
  "+  db.run(`DELETE FROM orders WHERE id = ${req.params.id}`);",
  "+  return res.status(204);",
  " }",
].join("\n");

const IDOR_FINDING = {
  kind: "unsafe",
  location: "src/orders.ts:13-14",
  explanation:
    "X-02: DELETE checks that req.user exists but omits AND user_id = req.user.id, so any signed-in user can delete another user's order.",
};

function request(overrides: Partial<HighRiskReviewRequest> = {}): HighRiskReviewRequest {
  return {
    taskId: "T-ORDERS",
    attemptId: "A-1",
    touches: ["auth"],
    hintRetryLevel: 0,
    tagDrift: false,
    diff: IDOR_DIFF,
    must: [{ id: "REQ-DELETE", text: "A user can delete only their own order." }],
    rules: [{ id: "X-02", text: "Every order mutation is scoped to the signed-in user." }],
    staticAudit: {
      taskId: "T-ORDERS",
      passed: true,
      fingerprint: "audit-fp-1",
      hardFindingCount: 0,
      softFindingCount: 0,
    },
    workerFamily: "openai",
    ...overrides,
  };
}

function cssDiff(): string {
  const lines = [
    "diff --git a/src/tokens.css b/src/tokens.css",
    "--- a/src/tokens.css",
    "+++ b/src/tokens.css",
    "@@ -1,2 +1,18 @@",
    " :root {",
  ];
  for (let index = 0; index < 16; index += 1) {
    lines.push(`+  --space-${String(index)}: 4px;`);
  }
  lines.push(" }");
  return lines.join("\n");
}

describe("high-risk diff reviewer wiring (system core)", () => {
  const dbs: SpecialistStateDb[] = [];
  const labs: Lab[] = [];

  beforeAll(() => {
    warmPlannerStateTemplate();
  });

  afterAll(() => {
    discardPlannerStateTemplate();
  });

  afterEach(() => {
    for (const db of dbs.splice(0)) db.close();
    for (const env of labs.splice(0)) env.cleanup();
  });

  it("binds BudgetLedgerRepo and CompletenessGateRunner asynchronously", async () => {
    const specDb = SpecialistStateDb.memory();
    dbs.push(specDb);
    const ledger = bindBudgetLedger(specDb.stateDb);
    const envelope = bindBudgetLedgerReviewEnvelope(ledger, {
      scopeKind: "project",
      scopeId: "proj-specialists",
      limitUnits: 20_000,
    });
    const gate = bindCompletenessGate(createCompletenessGateRunner(), (taskId) => ({
      taskId,
      featureId: "F-ORDERS",
      actor: "worker",
      baseRef: "HEAD~1",
      candidateRef: "HEAD",
      files: [{ path: "src/orders.ts", status: "modified", afterText: "export const ok = true;\n" }],
      produces: [],
      schemaFields: [],
      staticData: [],
      approvedDeferralIds: [],
      excludedGeneratedPaths: [],
      seedFixturePaths: [],
      protectedTestPaths: [],
      protectedTestConfigPaths: [],
      lockedSnapshotPaths: [],
      verificationScopeGrant: false,
      writeScope: ["src/"],
      integratorConflictHunks: [],
      declaredSharedFiles: [],
      errorHandlingRequiresSurface: false,
      entryPoints: [],
      registeredAssets: [],
      publicFiles: [],
      assetModuleSources: [],
      visibleExampleLiterals: [],
      deletionDeclared: false,
      justifiedTaskNotes: [],
      registry: { names: [] },
      vaultSecrets: [],
    }));
    const model = new FakeModelAdapter().enqueue("reviewer@1", {
      findings: [IDOR_FINDING],
      verdict: "concerns",
    });
    const reviewer = new HighRiskDiffReviewer({
      model,
      roster: ROSTER,
      envelope,
      staticAuditGate: gate,
    });
    const res = await reviewer.review(request({ staticAudit: null }));
    expect(res.status).toBe("blocked_merge");
    expect(envelope.spentUnits).toBe(res.tokensSpent);
    expect(model.calls[0]?.prompt).toContain("passed");
  });

  it("wires optional HighRiskDiffReviewer into SequentialBuildRunner", async () => {
    const env = fakeLab();
    labs.push(env);
    env.db.ensureProject({ wave: 1, gate0: "PASSED" });
    feature(env, "auth", 1);
    task(env, { id: "T-auth", feature: "auth", title: "Auth endpoint", basis: "explicit", tags: ["auth"] });

    const model = new FakeModelAdapter()
      .enqueue("reviewer@1", {
        findings: [
          {
            kind: "unsafe",
            location: "src/T-auth.ts:1-1",
            explanation: "T-auth: missing user check allows another user to bypass auth.",
          },
        ],
        verdict: "concerns",
      })
      .enqueue("reviewer@1", { findings: [], verdict: "ok" });

    const reviewer = new HighRiskDiffReviewer({ model, roster: ROSTER });
    const runner = new SequentialBuildRunner({
        ...passingChecks(),
        smoke: passingSmoke(),
      db: env.db,
      git: env.git,
      worker: writingWorker((ctx) =>
        ctx.hintStep === 0
          ? "export const unsafe = req.params.id;\n"
          : "export const safe = req.user.id;\n",
      ),
      reviewer,
    });
    const report = await runner.run({ maxTasks: 5 });
    expect(report.merged).toContain("T-auth");
    expect(model.calls).toHaveLength(2);
  });
});
