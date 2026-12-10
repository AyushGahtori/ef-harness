/** Scripted discovery decisions and architect model for the offline pipeline tests (copied from live-activity-pipeline.release.test.ts). */
import type { ArchitectModelPort } from "@ef-harness/planner";
import { advertisedRequirementIds } from "@ef-harness/planner";
import type { DiscoveryReadiness } from "@ef-harness/shared-contracts";
import type { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

export function seedSettledDiscoveryDecisions(
  runtime: Awaited<ReturnType<ProjectRuntimeManager["createProject"]>>,
): DiscoveryReadiness {
  const repo = runtime.discovery.repo;
  const entries: ReadonlyArray<{
    readonly criterionId: string;
    readonly title: string;
    readonly value: string;
    readonly basis: "explicit" | "derived" | "delegated";
  }> = [
    { criterionId: "product.purpose", title: "Main product goal", value: "Track team standups cleanly", basis: "explicit" },
    { criterionId: "product.audience", title: "First users", value: "Engineering teams in browser", basis: "explicit" },
    { criterionId: "workflows.primary", title: "Core workflow", value: "Post and review daily standups", basis: "explicit" },
    { criterionId: "delivery.platform", title: "Delivery platform", value: "mobile_first_web", basis: "derived" },
    { criterionId: "actors.roles", title: "User roles", value: "owner_and_admin", basis: "delegated" },
    { criterionId: "data.entities", title: "Saved items", value: "sample_plus_add", basis: "derived" },
    { criterionId: "constraints.stack_preferences", title: "Tech stack", value: "TypeScript web UI with local files", basis: "delegated" },
    { criterionId: "deploy.target", title: "Deployment target", value: "local_browser", basis: "delegated" },
    { criterionId: "product.stage", title: "Release level", value: "mvp", basis: "delegated" },
    { criterionId: "constraints.deadline_budget", title: "Budget", value: "local_only", basis: "delegated" },
  ];
  const change = repo.allocateChangeSet({
    origin: "chat",
    author: "discovery",
    summary: "Seed settled discovery decisions",
  });
  const scope = repo.latestScope(runtime.workItemId);
  const scopeRev = scope?.scope.scopeRev ?? 1;
  for (const item of entries) {
    const existing = repo.findDecisionByCriterion(runtime.workItemId, item.criterionId);
    if (existing) {
      repo.updateDecision({
        id: existing.id,
        title: item.title,
        text: item.value,
        fields: {
          ...existing.fields,
          criterion: item.criterionId,
          criterionId: item.criterionId,
          status: "settled",
          basis: item.basis,
          value: item.value,
          selectedOptionId: item.value,
          work_item: runtime.workItemId,
        },
        changeSetId: change.id,
        rev: change.rev,
        expectedVersion: existing.version,
      });
    } else {
      const decisionId = `decision:${runtime.workItemId}:${item.criterionId}`;
      repo.insertDecision({
        id: decisionId,
        title: item.title,
        text: item.value,
        fields: {
          criterion: item.criterionId,
          criterionId: item.criterionId,
          status: "settled",
          basis: item.basis,
          value: item.value,
          selectedOptionId: item.value,
          work_item: runtime.workItemId,
        },
        changeSetId: change.id,
        rev: change.rev,
      });
      repo.insertScopeCriterion({
        workItemId: runtime.workItemId,
        scopeRev,
        decisionId,
        neededForPlanning: true,
        critical: item.criterionId === "product.purpose",
      });
    }
  }
  return {
    known: {
      settledTotal: entries.length,
      activeDenominator: entries.length,
      explicitCount: 3,
      derivedCount: 2,
      delegatedCount: 5,
      defaultedCount: 0,
      observedCount: 0,
      deferredCount: 0,
      openMustAsk: 0,
      openStandard: 0,
      partial: 0,
      missing: 0,
      conflict: 0,
      pendingVerification: 0,
      blockingCount: 0,
    },
    canStart: { ready: true, disposition: "active", headline: "Ready to plan", blockers: [] },
  };
}

export function scriptedArchitectModel(): ArchitectModelPort {
  return {
    complete: (request) => {
      // Ids come from the synthesizer's own prompt parser, so this double follows the real layout.
      const requirementIds = advertisedRequirementIds(request.prompt);
      return JSON.stringify({
        components: [
          {
            id: "component:web-app",
            name: "web-app",
            boundary: "Single browser surface that renders the whole app.",
            action: "keep",
          },
        ],
        entities: [],
        contracts: [],
        rules: [],
        conventions: ["All persistent state lives in browser-local storage under one namespace."],
        env_manifest: [],
        risks: [],
        topology: { directories: ["src"], packages: [{ name: "app", path: ".", runtime: "browser" }] },
        stack: [{ name: "TypeScript", version: "5", boundary: "Application code." }],
        auth: {
          model: "local-profile",
          tenant: "single-browser",
          session: "Local browser state with no remote login.",
          contract_id: "contract:auth-session",
        },
        feature_map: [
          {
            id: "F-Core",
            title: "Core app surface",
            depends_on: [],
            requirements: requirementIds,
            owns: [],
          },
        ],
        seams: [],
        diagrams: [
          { id: "diagram:context", kind: "context", source: "flowchart LR\n  Team[Team member] --> App[Standup app]" },
          { id: "diagram:data-flow", kind: "data_flow", source: "flowchart TD\n  Core[F-Core] --> Store[(Local storage)]" },
        ],
        adrs: [],
        events: [],
        routes: [{ kind: "page_route", value: "/", owner: "F-Core" }],
        error_envelope: "The UI surfaces a retry action when local storage writes fail.",
        response_convention: "Modules return typed { ok, data } results.",
        rewrites: [],
      });
    },
  };
}

