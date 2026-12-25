/** PlanningStage: per-wave architecture synthesis. */

import { DuplicateCurrentEdgeError, bindKnowledgeGraph } from "@ef-harness/db";
import {
  FeatureArchitectureSynthesizer,
  PHASE0_FOUNDATION,
  requiredScreenStates,
  type FeatureArchSynthesisResult,
  type FeatureArchitecturePersistResult,
  type FeatureInput as FeatureArchFeatureInput,
} from "@ef-harness/planner";
import type { LockedArchitectureSummary } from "./architecture-stage.js";
import type {
  PlanningContractSpec,
  PlanningFeatureSpec,
  PlanningRequirementSpec,
  PlanningStage,
} from "./planning-stage.js";
import { specItemId } from "./planning-stage-support.js";

export async function synthesizeWaveArchitectures(
  self: PlanningStage,
  plannedWaves: readonly { readonly index: number; readonly featureIds: readonly string[] }[],
  allSpecs: readonly PlanningFeatureSpec[],
  requirements: readonly PlanningRequirementSpec[],
  contracts: readonly PlanningContractSpec[],
  architecture: LockedArchitectureSummary | undefined,
  waveTokenBudget: number,
): Promise<FeatureArchitecturePersistResult | null> {
  if (allSpecs.length === 0 || plannedWaves.length === 0) return null;
  const specById = new Map(allSpecs.map((spec) => [spec.id, spec]));
  let lastResult: FeatureArchitecturePersistResult | null = null;
  const combinedNodes = new Map<string, FeatureArchSynthesisResult["nodes"][number]>();
  const combinedEdges = new Map<string, FeatureArchSynthesisResult["edges"][number]>();
  const combinedIssues: FeatureArchSynthesisResult["issues"][number][] = [];
  const combinedShards: FeatureArchSynthesisResult["shards"][number][] = [];
  const combinedCcrs: FeatureArchSynthesisResult["ccrProposals"][number][] = [];
  const priorFeatureIds: string[] = [];

  for (const wave of plannedWaves) {
    const waveSpecs = wave.featureIds
      .map((id) => specById.get(id))
      .filter((spec): spec is PlanningFeatureSpec => Boolean(spec));
    if (waveSpecs.length === 0) continue;
    const waveResult = await self.synthesizeSingleWaveArchitecture(
      wave.index,
      waveSpecs,
      priorFeatureIds,
      requirements,
      contracts,
      architecture,
      waveTokenBudget,
    );
    if (!waveResult) continue;
    for (const spec of waveSpecs) priorFeatureIds.push(spec.id);
    lastResult = waveResult;
    for (const node of waveResult.drafted.nodes) combinedNodes.set(node.id, node);
    for (const edge of waveResult.drafted.edges) {
      combinedEdges.set(`${edge.src}\u0000${edge.type}\u0000${edge.dst}`, edge);
    }
    combinedIssues.push(...waveResult.drafted.issues);
    combinedShards.push(...waveResult.drafted.shards);
    combinedCcrs.push(...waveResult.drafted.ccrProposals);
    if (!waveResult.persisted || waveResult.drafted.status !== "accepted") {
      return {
        ...waveResult,
        drafted: {
          ...waveResult.drafted,
          nodes: [...combinedNodes.values()],
          edges: [...combinedEdges.values()],
          issues: combinedIssues,
          shards: combinedShards,
          ccrProposals: combinedCcrs,
        },
      };
    }
  }

  if (!lastResult) return null;
  return {
    ...lastResult,
    drafted: {
      ...lastResult.drafted,
      nodes: [...combinedNodes.values()],
      edges: [...combinedEdges.values()],
      issues: combinedIssues,
      shards: combinedShards,
      ccrProposals: combinedCcrs,
    },
  };
}

export async function synthesizeSingleWaveArchitecture(
  self: PlanningStage,
  waveIndex: number,
  waveSpecs: readonly PlanningFeatureSpec[],
  priorFeatureIds: readonly string[],
  requirements: readonly PlanningRequirementSpec[],
  contracts: readonly PlanningContractSpec[],
  architecture: LockedArchitectureSummary | undefined,
  waveTokenBudget: number,
): Promise<FeatureArchitecturePersistResult | null> {
  if (waveSpecs.length === 0) return null;
  const synth = new FeatureArchitectureSynthesizer(self.stateDb);
  const waveIds = new Set(waveSpecs.map((f) => f.id));
  const savedIds = savedContractIds(self);
  const features: FeatureArchFeatureInput[] = waveSpecs.map((feature) => {
    const slug = (feature.slug ?? feature.id.replace(/^F-/, "")).toLowerCase();
    // A requirement id is a graph node id, so a repeated id would be emitted as a duplicate node.
    const seenReqIds = new Set<string>();
    const featReqs = requirements.filter((req) => {
      if (req.featureId !== feature.id || seenReqIds.has(req.id)) return false;
      seenReqIds.add(req.id);
      return true;
    });
    const surface = feature.surface ?? "web";
    const { endpoints, noOwnEndpoint } = featureEndpoints(feature, slug, contracts, savedIds);
    const seams: FeatureArchFeatureInput["seams"] =
      feature.seams && feature.seams.length > 0
        ? [...feature.seams]
        : endpoints.length === 0
          ? []
          : [
            {
              templateId: "S-02",
              sharedName: `${endpoints[0]?.method ?? "GET"} ${endpoints[0]?.path ?? `/api/${slug}`}`,
              peer: PHASE0_FOUNDATION,
            },
          ];
    const tags = [
      ...(feature.tags ?? (surface === "api" ? ["route"] : ["interactive_ui", "form_input"])),
    ];
    const rawRouteHint = feature.routeHints?.[0]?.trim().replace(/^#/, "").split(/\s+/)[0] ?? "";
    const screenRoute =
      rawRouteHint.length > 0
        ? rawRouteHint.startsWith("/")
          ? rawRouteHint
          : `/${rawRouteHint}`
        : `/${slug}`;
    const screens: readonly unknown[] =
      feature.screens && feature.screens.length > 0
        ? [...feature.screens]
        : surface === "web" && endpoints.length > 0
          ? [
              {
                slug: `${slug}-view`,
                title: feature.title,
                route: screenRoute,
                roles: ["User"],
                templateId: "list-detail",
                components: [
                  {
                    id: "header",
                    primitive: "PageHeader",
                    label: feature.title,
                    children: [
                      { id: "action", primitive: "Button", label: "Continue", variant: "primary" },
                    ],
                  },
                  { id: "empty", primitive: "EmptyState", label: "Nothing here yet" },
                  { id: "failed", primitive: "ErrorState", label: "Could not load view" },
                ],
                states: requiredScreenStates(tags),
                labels: [
                  { id: "header", text: feature.title },
                  { id: "action", text: "Continue" },
                  { id: "empty", text: "Nothing here yet" },
                  { id: "failed", text: "Could not load view" },
                ],
                copyConstraints: ["Empty copy is Nothing here yet."],
                keyboardOrder: ["action"],
                endpoints: [
                  {
                    id: `fetch-${slug}`,
                    kind: "fetch",
                    method: endpoints[0]?.method ?? "GET",
                    path: endpoints[0]?.path ?? `/api/${slug}`,
                  },
                ],
                tags,
              },
            ]
          : [];
    return {
      id: feature.id,
      slug,
      title: feature.title,
      surface,
      requirements: featReqs.map((r) => r.id),
      // `specItemId` passes spec-expansion ids (`SI-`, `rule:`, `spec:`) through unchanged. Those are
      // already emitted as catalog requirement nodes below, so a second spec item with the same
      // id would be a duplicate node (and a duplicate `implements` edge).
      specItems: featReqs
        .filter((r) => specItemId(r.id) !== r.id)
        .map((r) => ({ id: specItemId(r.id), text: r.ears })),
      edgeCases: [],
      writePaths: [...(feature.writePaths ?? [`src/${slug}/index.ts`])],
      schemaDeltas: [...(feature.schemaDeltas ?? [])],
      endpoints,
      ...(noOwnEndpoint && endpoints.length === 0 ? { noInterface: true as const } : {}),
      cliCommands: [...(feature.cliCommands ?? [])],
      seams,
      transitions: [...(feature.transitions ?? [{ from: "idle", to: "active", event: "submit" }])],
      failureModes: [...(feature.failureModes ?? ["validation_error"])],
      journey: [...(feature.journey ?? [`Open ${feature.title}`])],
      screens,
      tags,
      dependsOn: [...(feature.dependsOn ?? [])],
      references: [],
      sequenceMermaid:
        feature.sequenceMermaid ??
        `sequenceDiagram\n  User->>${slug}: interact\n  ${slug}-->>User: updated`,
      stateMermaid: feature.stateMermaid ?? `stateDiagram-v2\n  [*] --> idle\n  idle --> active`,
      rules: [...(feature.rules ?? [])],
    };
  });

  const catalogSeen = new Set<string>();
  const catalogRequirements = requirements
    .filter((req) => {
      if (!waveIds.has(req.featureId) || catalogSeen.has(req.id)) return false;
      catalogSeen.add(req.id);
      return true;
    })
    .map((req) => ({ id: req.id, text: req.ears }));
  const request = {
    mergedWave: Math.max(0, waveIndex - 1),
    targetWave: waveIndex,
    preCodePlan: true,
    ...(priorFeatureIds.length > 0 ? { priorFeatureIds: [...priorFeatureIds] } : {}),
    waveTokenBudget,
    features,
    skeleton: {
      locked: architecture?.locked ?? false,
      tables: (architecture?.tables ?? []).map((table) => ({
        name: table.name,
        locked: table.locked,
        columns: table.columns.map((c) => ({ ...c })),
      })),
    },
    requirements: catalogRequirements,
    collisionPolicy: "hoist-shared" as const,
  };

  const preExistingEdges = self.snapshotFeatureEdges([...waveIds]);
  let result: FeatureArchitecturePersistResult;
  try {
    result = await synth.synthesize(request);
  } catch (error) {
    if (!(error instanceof DuplicateCurrentEdgeError) || preExistingEdges.length === 0) {
      throw error;
    }
    bindKnowledgeGraph(self.stateDb).commitChangeSet({
      origin: "planner",
      author: "planning-stage",
      summary: "refresh feature architecture edges",
      edges: preExistingEdges.map((edge) => ({ op: "retire" as const, ...edge })),
    });
    result = await synth.synthesize(request);
  } finally {
    self.restoreFeatureEdges(preExistingEdges);
  }

  if (result.conflict) {
    const drafted: FeatureArchSynthesisResult = {
      ...result.drafted,
      status: "rejected",
      persisted: false,
      issues: [...result.drafted.issues, { code: "name_collision", message: result.conflict }],
    };
    return { ...result, persisted: false, drafted };
  }
  return result;
}

type EndpointMethod = FeatureArchFeatureInput["endpoints"][number]["method"];

/** The architect's own contract as an endpoint. One that is already saved is only linked, so a thinner copy never replaces it. */
/**
 * What a feature's endpoints are. Once the architect has written contracts, only a contract is an endpoint: the
 * feature's own, else the ones it uses. A feature with neither has none. A path is guessed only before that.
 */
export function featureEndpoints(
  feature: PlanningFeatureSpec,
  slug: string,
  contracts: readonly PlanningContractSpec[],
  savedIds: ReadonlySet<string>,
): { readonly endpoints: FeatureArchFeatureInput["endpoints"]; readonly noOwnEndpoint: boolean } {
  // Only contracts with a real HTTP route become endpoints. A route-less contract (for example the
  // synthesized contract:auth-session) has no path, and screen-spec rejects an empty path.
  const http = contracts.filter((c) => c.route.trim().startsWith("/"));
  const own = http.filter((c) => c.featureId === feature.id);
  const guessed = (feature.endpoints ?? []).map((endpoint) => ({
    endpoint,
    contract: http.find((c) => c.route.trim() === endpoint.path && toEndpointMethod(c.method) === endpoint.method),
  }));
  if (http.length === 0) {
    return {
      endpoints:
        guessed.length > 0
          ? guessed.map((item) => item.endpoint)
          : [{ id: `EP-${slug}`, method: "GET" as const, path: `/api/${slug}`, request: "{ }", response: `{ ${slug}: unknown }`, errors: ["400", "500"] }],
      noOwnEndpoint: false,
    };
  }
  const named = guessed.flatMap((item) => (item.contract ? [item.contract] : []));
  const mine = [...new Set([...named.filter((c) => c.featureId === feature.id), ...own])];
  const used = http.filter((c) => c.featureId !== feature.id && savedIds.has(c.id) && (named.includes(c) || (c.consumers ?? []).includes(feature.id)));
  return {
    // Another feature's contract is read, never made again.
    endpoints: [...mine.map((c) => declaredEndpoint(c, savedIds.has(c.id))), ...used.map((c) => declaredEndpoint(c, true))],
    noOwnEndpoint: mine.length === 0,
  };
}

function declaredEndpoint(contract: PlanningContractSpec, saved: boolean): FeatureArchFeatureInput["endpoints"][number] {
  const errors = (contract.statuses ?? []).filter((status) => status.code >= 400).map((status) => String(status.code));
  return {
    id: contract.id,
    method: toEndpointMethod(contract.method),
    path: contract.route.trim(),
    request: contract.requestType ?? `${contract.schemaName}Request`,
    response: contract.responseType ?? `${contract.schemaName}Response`,
    errors: errors.length > 0 ? [...new Set(errors)] : ["400", "422"],
    ...(saved ? { declared: true as const } : {}),
  };
}

/** The HTTP method a contract declares, when it is one the endpoint spec accepts; otherwise POST. */
function toEndpointMethod(method: string | undefined): EndpointMethod {
  const upper = method?.trim().toUpperCase();
  if (upper === "GET" || upper === "POST" || upper === "PUT" || upper === "PATCH" || upper === "DELETE") {
    return upper;
  }
  return "POST";
}

function savedContractIds(self: PlanningStage): ReadonlySet<string> {
  const rows = self.stateDb.writer.all("SELECT id FROM nodes WHERE kind = 'contract' AND status = 'active'") as readonly { readonly id: string }[];
  return new Set(rows.map((row) => row.id));
}

export function snapshotFeatureEdges(
  self: PlanningStage,
  featureIds: readonly string[],
): Array<{ src: string; type: string; dst: string }> {
  const idSet = new Set(featureIds);
  const rows = self.stateDb.writer.all(
    "SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL",
  ) as readonly Record<string, unknown>[];
  const saved: Array<{ src: string; type: string; dst: string }> = [];
  for (const row of rows) {
    if (typeof row.src !== "string" || typeof row.type !== "string" || typeof row.dst !== "string")
      continue;
    if (idSet.has(row.src)) {
      saved.push({ src: row.src, type: row.type, dst: row.dst });
    }
  }
  return saved;
}

export function restoreFeatureEdges(
  self: PlanningStage,
  saved: readonly { src: string; type: string; dst: string }[],
): void {
  if (saved.length === 0) return;
  const existing = new Set<string>();
  const rows = self.stateDb.writer.all(
    "SELECT src, type, dst FROM edges WHERE valid_to_rev IS NULL",
  ) as readonly Record<string, unknown>[];
  for (const row of rows) {
    if (
      typeof row.src === "string" &&
      typeof row.type === "string" &&
      typeof row.dst === "string"
    ) {
      existing.add(`${row.src}\u0000${row.type}\u0000${row.dst}`);
    }
  }
  const missing = saved.filter(
    (edge) => !existing.has(`${edge.src}\u0000${edge.type}\u0000${edge.dst}`),
  );
  if (missing.length === 0) return;
  bindKnowledgeGraph(self.stateDb).commitChangeSet({
    origin: "planner",
    author: "planning-stage",
    summary: "restore feature-level graph edges",
    edges: missing.map((edge) => ({ op: "create" as const, ...edge })),
  });
}
