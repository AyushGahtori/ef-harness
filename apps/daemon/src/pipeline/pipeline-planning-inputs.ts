/** Builds architecture requirements and planning inputs from the expanded spec and the locked architecture. */

import crypto from "node:crypto";
import type { ProjectStateDb } from "@ef-harness/db";
import { PHASE0_FOUNDATION, permissionLines, productRequirements, productRuleLines, workerQualityLines, type ProjectKind } from "@ef-harness/planner";
import { type ArchitectureStageAccepted } from "./architecture-stage.js";
import {
  type PlanningContractSpec,
  type PlanningEntitySpec,
  type PlanningFeatureSpec,
  type PlanningRequirementSpec,
} from "./planning-stage.js";
import { type ExpandedSpecArtifact } from "./spec-expansion-stage.js";

export function toProjectKind(profile: ExpandedSpecArtifact["profile"]): ProjectKind {
  if (profile === "headless_cli") return "cli_tool";
  if (profile === "backend_api") return "api_service";
  return "web_saas";
}

function toArchBasis(
  basis: string,
): "explicit" | "derived" | "delegated" | "defaulted" | "proposed" | "observed" {
  if (
    basis === "explicit" ||
    basis === "derived" ||
    basis === "delegated" ||
    basis === "defaulted" ||
    basis === "proposed" ||
    basis === "observed"
  ) {
    return basis;
  }
  return "derived";
}

const MAX_GROUPED_CELL_REQUIREMENTS = 64;

function isExcludedByNegativeConstraints(
  text: string,
  negativeConstraints: readonly string[],
): boolean {
  if (!negativeConstraints.includes("no_payments")) return false;
  return /\b(?:payment|billing|subscription|stripe|checkout|invoice|monetiz)\b/i.test(text);
}

export function readNegativeConstraints(stateDb: ProjectStateDb): string[] {
  try {
    const raw = stateDb.getMeta("discovery_negative_constraints");
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

/** A collapsed matrix rule that only says a case does not happen, or is still open. */
export function saysNothingToBuild(text: string): boolean {
  return /^ALL\b[^\n]*=>\s*(?:not_applicable|open_[a-z_]+)\b/i.test(text);
}

/** The rules every worker is told, once each: the architecture graph holds the same rules as the spec. */
export function universalRuleLines(
  ...sources: readonly (readonly { readonly id: string; readonly text: string }[])[]
): string[] {
  const lines = sources
    .flat()
    .filter((rule) => !saysNothingToBuild(rule.text) && !rule.id.includes(":not_applicable"))
    .map((rule) => `${rule.id}: ${rule.text}`);
  return [...new Set(lines)];
}

/** What the architect is told about the features of the design before a change. */
export function existingFeaturesNote(ids: readonly string[], productPlan: boolean): string {
  const note = productPlan
    ? "Names from the earlier design: reuse an id and its title when a feature serves the same capability. A feature that serves no capability is dropped. Earlier ids"
    : "Keep the id and title of every feature the change does not touch";
  return `${note}: ${ids.join(", ")}.`.slice(0, 2_000);
}

/** A product plan is built as an app with screens unless it is an API or a command line tool. */
export const hasScreens = (profile: ExpandedSpecArtifact["profile"]): boolean => profile !== "headless_cli" && profile !== "backend_api";

/**
 * What workers are told. With a product plan no generated matrix line is sent: who may do what comes from its
 * permissions, and the rest is said in plain quality lines.
 */
export function workerRuleLines(
  expandedSpec: ExpandedSpecArtifact,
  archRules: readonly { readonly id: string; readonly text: string }[],
): string[] {
  const plan = expandedSpec.productPlan;
  if (!plan) return universalRuleLines(expandedSpec.rules, archRules);
  const other = (rules: readonly { readonly id: string; readonly text: string }[]) => rules.filter((rule) => !/^rule:M\d/.test(rule.id));
  return [
    ...universalRuleLines(other(expandedSpec.rules), other(archRules)),
    ...productRuleLines(plan),
    ...permissionLines(plan),
    ...workerQualityLines(plan, { screens: hasScreens(expandedSpec.profile), answers: expandedSpec.decisions.map((item) => item.value) }),
  ];
}

/** What the design fixed once and every task must follow: how long typed text may be, and what one key stands for. */
export function sharedRuleLines(
  entities: readonly { readonly table?: string; readonly firstRow?: string; readonly columns?: readonly { readonly name: string; readonly max_length?: number }[] }[],
  contracts: readonly object[],
): string[] {
  const limits = entities.flatMap((entity) =>
    (entity.columns ?? []).flatMap((column) => (column.max_length ? [`${entity.table ?? ""}.${column.name} at most ${String(column.max_length)} characters`] : [])),
  );
  const starts = entities.flatMap((entity) => (/^start\b/i.test(entity.firstRow ?? "") ? [`${entity.table ?? ""}: ${entity.firstRow!.replace(/^start\W*/i, "")}`] : []));
  return [
    ...(limits.length === 0 ? [] : [`Longest text, the same in the page, the server and the table: ${limits.join("; ")}.`]),
    ...(starts.length === 0 ? [] : [`Saved at the app's first start, by the code that owns the table and only while the table is empty: ${starts.join("; ")}.`]),
    ...(/idempotency.?key/i.test(JSON.stringify(contracts))
      ? ["An idempotency key belongs to one attempt of the person: made when the form is opened, sent again on a double press or a retry after a lost answer, and made new only after success."]
      : []),
  ];
}

/** The requirements of architecture and planning: from the product plan when there is one, else from the matrices. */
export function buildArchitectureRequirements(
  expandedSpec: ExpandedSpecArtifact,
  negativeConstraints: readonly string[] = [],
): Array<{
  readonly id: string;
  readonly kind: "spec_item" | "edge_case" | "rule" | "journey";
  readonly title: string;
  readonly text: string;
  readonly basis: "explicit" | "derived" | "delegated" | "defaulted" | "proposed" | "observed";
  readonly sketch?: string;
}> {
  if (expandedSpec.productPlan) {
    // Not filtered by the negative constraints: the plan was checked against them, and "no online payment" must stay.
    return productRequirements(expandedSpec.productPlan, expandedSpec.decisions, { screens: hasScreens(expandedSpec.profile) }).map((item) => ({ ...item, kind: "spec_item" as const }));
  }
  const out: Array<{
    readonly id: string;
    readonly kind: "spec_item" | "edge_case" | "rule" | "journey";
    readonly title: string;
    readonly text: string;
    readonly basis: "explicit" | "derived" | "delegated" | "defaulted" | "proposed" | "observed";
  }> = [];
  const seen = new Set<string>();
  const claimId = planNodeIdAllocator();

  for (const req of expandedSpec.requirements) {
    if (req.id.startsWith("cell:") || req.id.startsWith("expanded:")) continue;
    const body = req.earsText || req.text;
    if (saysNothingToBuild(body)) continue;
    if (isExcludedByNegativeConstraints(`${req.id} ${body}`, negativeConstraints)) continue;
    const id = claimId(req.id);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      kind: "spec_item",
      title: body.slice(0, 80) || id,
      text: body,
      basis: toArchBasis(req.basis),
    });
  }

  // Group repetitive expanded matrix cells by (matrixId, axisSubject) to prevent
  // 700+ duplicate matrix cells from blowing up prompt tokens (~20K -> ~3-4K tokens).
  const groupedCells = new Map<
    string,
    {
      readonly firstCell: ExpandedSpecArtifact["cells"][number];
      readonly subject: string | null;
      readonly cases: string[];
      readonly titles: string[];
      readonly sampleStatements: string[];
    }
  >();

  for (const cell of expandedSpec.cells) {
    if (cell.disposition !== "filled" || !cell.earsText || !cell.basis) continue;
    if (
      isExcludedByNegativeConstraints(
        `${cell.cellId} ${cell.title} ${cell.earsText}`,
        negativeConstraints,
      )
    ) {
      continue;
    }
    const part = cellSubject(cell.matrixId, cell.title);
    const groupKey = `${cell.matrixId}:${part?.subject ?? (cell.title.split(":")[0]?.trim() || cell.matrixId)}`;
    const existing = groupedCells.get(groupKey);
    if (existing) {
      if (part !== null && !existing.cases.includes(part.name)) existing.cases.push(part.name);
      if (!existing.titles.includes(cell.title) && existing.titles.length < 4) {
        existing.titles.push(cell.title);
      }
      if (
        existing.sampleStatements.length < 4 &&
        !existing.sampleStatements.includes(cell.earsText)
      ) {
        existing.sampleStatements.push(cell.earsText);
      }
      continue;
    }
    groupedCells.set(groupKey, {
      firstCell: cell,
      subject: part?.subject ?? null,
      cases: part === null ? [] : [part.name],
      titles: [cell.title],
      sampleStatements: [cell.earsText],
    });
  }

  const byMatrix = new Map<
    string,
    Array<typeof groupedCells extends Map<string, infer V> ? V : never>
  >();
  for (const group of groupedCells.values()) {
    const matrixId = group.firstCell.matrixId;
    const list = byMatrix.get(matrixId) ?? [];
    list.push(group);
    byMatrix.set(matrixId, list);
  }
  const queues = [...byMatrix.values()];
  const picked: Array<(typeof queues)[number][number]> = [];
  while (
    picked.length < MAX_GROUPED_CELL_REQUIREMENTS &&
    queues.some((queue) => queue.length > 0)
  ) {
    for (const queue of queues) {
      const next = queue.shift();
      if (!next) continue;
      picked.push(next);
      if (picked.length >= MAX_GROUPED_CELL_REQUIREMENTS) break;
    }
  }
  let groupedCount = 0;
  for (const group of picked) {
    if (groupedCount >= MAX_GROUPED_CELL_REQUIREMENTS) break;
    const cell = group.firstCell;
    const id = claimId(cell.requirementId ?? `expanded:${expandedSpec.workItemId}:${cell.cellId}`);
    if (seen.has(id)) continue;
    seen.add(id);
    groupedCount += 1;
    const text = groupedText(cell.matrixId, group);
    out.push({
      id,
      kind: "spec_item",
      title: group.titles.length > 1 && group.subject !== null ? `${cell.matrixId} ${group.subject}` : cell.title,
      text,
      basis: cell.basis!,
    });
  }

  return out;
}

/** What a matrix cell is about (a route, a record, a screen) and which case of it, from its title `M04 <a> <b>`. */
function cellSubject(matrixId: string, title: string): { readonly subject: string; readonly name: string } | null {
  const [matrix, a, b, ...rest] = title.split(" ");
  if (matrix !== matrixId || a === undefined || b === undefined || rest.length > 0) return null;
  const nested = /^(?:ui|st|ea|ep)\/([^/]+)\//.exec(b);
  if (matrixId === "M06") return { subject: "states", name: `${a} to ${b}` };
  if (nested === null) return { subject: a, name: b };
  // Who may do what stays one requirement for each role.
  return { subject: matrixId === "M01" ? `${a} ${nested[1]!}` : nested[1]!, name: b.slice(nested[0].length) };
}

/** One requirement for all the cases of one subject: nothing is dropped, the cases are listed. */
function groupedText(
  matrixId: string,
  group: { readonly subject: string | null; readonly cases: readonly string[]; readonly titles: readonly string[]; readonly sampleStatements: readonly string[] },
): string {
  if (group.titles.length < 2) return group.sampleStatements[0]!;
  if (matrixId === "M04" && group.subject !== null) {
    const errors = group.cases.filter((code) => !code.startsWith("2"));
    const failure = errors.length === 0 ? "" : ` It shall answer with the shared error envelope for HTTP ${errors.join(", ")}.`;
    return `When a caller requests ${group.subject}, the API shall answer a success with HTTP 200 or 201.${failure}`;
  }
  if (group.subject === null) return `${group.sampleStatements.join(" ")} [Grouped matrix ${matrixId} cases: ${group.titles.join(", ")}]`;
  return `${group.sampleStatements.join(" ")} Cases for ${group.subject}: ${group.cases.join(", ")}.`;
}

const PLAN_NODE_ID_MAX_CHARS = 56;

/**
 * Spec-expansion ids are state.db node ids and may carry `/` (entity-action and screen-state
 * matrix axes render as `ea/<entity>/<action>` and `ui/<screen>/<state>`). The planner's
 * `system-architect@1`/`feature-planner@1` contracts only accept canonical node ids
 * (`^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$`), so the requirement ids that cross that boundary are
 * rewritten deterministically: invalid characters are replaced, and long ids are truncated with a
 * stable digest suffix so every id stays short enough for the planner to derive its own
 * `task-<feature>-<requirement>` / `visible-<requirement>` ids inside the same budget.
 */
function planNodeIdAllocator(): (raw: string) => string {
  const claimed = new Map<string, string>();
  return (raw: string): string => {
    const canonical = canonicalPlanNodeId(raw);
    const holder = claimed.get(canonical);
    if (holder === undefined || holder === raw) {
      claimed.set(canonical, raw);
      return canonical;
    }
    const disambiguated = `${canonical.slice(0, PLAN_NODE_ID_MAX_CHARS - 9)}-${shortDigest(raw)}`;
    claimed.set(disambiguated, raw);
    return disambiguated;
  };
}

function canonicalPlanNodeId(raw: string): string {
  const trimmed = raw.trim();
  const cleaned = trimmed.replace(/[^A-Za-z0-9._:-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "");
  const base = cleaned.length > 0 ? cleaned : "requirement";
  if (base.length <= PLAN_NODE_ID_MAX_CHARS) return base;
  return `${base.slice(0, PLAN_NODE_ID_MAX_CHARS - 9)}-${shortDigest(trimmed)}`;
}

function shortDigest(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 8);
}

/** Filesystem-safe module token for a requirement: `cell:M01:role.admin` -> `cell-M01-role.admin`. */
function requirementFileToken(requirementId: string): string {
  const cleaned = requirementId.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned : "requirement";
}

/** JSON-safe clone: bigint units become `{ $u: "<decimal>" }` so meta rows stay serializable. */
export function encodePlanBigInts(value: unknown): unknown {
  if (typeof value === "bigint") return { $u: value.toString() };
  if (Array.isArray(value)) return value.map((item) => encodePlanBigInts(item));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = encodePlanBigInts(item);
    }
    return out;
  }
  return value;
}

/** The features the user chose to leave out of this plan (P5). */
export const META_LEFT_OUT_FEATURES = "plan_left_out_features";

export function readLeftOutFeatures(stateDb: Pick<ProjectStateDb, "getMeta">): string[] {
  try {
    const parsed = JSON.parse(stateDb.getMeta(META_LEFT_OUT_FEATURES) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** Planning inputs without the left-out features: their requirements, contracts and records go with them. */
export function withoutFeatures<T extends ReturnType<typeof buildPlanningInputs>>(inputs: T, leftOut: readonly string[]): T {
  if (leftOut.length === 0) return inputs;
  const gone = new Set(leftOut);
  return {
    ...inputs,
    features: inputs.features
      .filter((feature) => !gone.has(feature.id))
      .map((feature) => (feature.dependsOn ? { ...feature, dependsOn: feature.dependsOn.filter((id) => !gone.has(id)) } : feature)),
    requirements: inputs.requirements.filter((item) => !gone.has(item.featureId)),
    contracts: inputs.contracts.filter((item) => !gone.has(item.featureId)),
    entities: inputs.entities.filter((item) => !gone.has(item.featureId)),
  };
}

export function buildPlanningInputs(
  expandedSpec: ExpandedSpecArtifact,
  arch: ArchitectureStageAccepted,
  negativeConstraints: readonly string[] = [],
): {
  readonly features: PlanningFeatureSpec[];
  readonly requirements: PlanningRequirementSpec[];
  readonly contracts: PlanningContractSpec[];
  readonly entities: PlanningEntitySpec[];
} {
  const surface: PlanningFeatureSpec["surface"] =
    expandedSpec.profile === "headless_cli"
      ? "cli"
      : expandedSpec.profile === "backend_api"
        ? "api"
        : "web";

  const featureNodes = arch.nodes.filter(
    (node) => node.kind === "feature" && node.id !== PHASE0_FOUNDATION && node.status === "active",
  );

  const dependsMap = new Map<string, string[]>();
  const implementsMap = new Map<string, string[]>();
  const featureIdSet = new Set(featureNodes.map((n) => n.id));
  for (const edge of arch.edges) {
    if (edge.type === "depends_on" && featureIdSet.has(edge.src) && featureIdSet.has(edge.dst)) {
      const list = dependsMap.get(edge.src) ?? [];
      list.push(edge.dst);
      dependsMap.set(edge.src, list);
    } else if (edge.type === "implements" && featureIdSet.has(edge.src)) {
      const list = implementsMap.get(edge.src) ?? [];
      list.push(edge.dst);
      implementsMap.set(edge.src, list);
    }
  }

  // Mark every root feature with dependsOn.length === 0 as a verticalSlice so alphabetical
  // sorting (e.g. F-Auth before F-Core) never leaves Wave 1 with zero buildable slices.
  const rootFeatureIds = new Set(
    featureNodes
      .filter((node) => (dependsMap.get(node.id) ?? []).length === 0)
      .map((node) => node.id),
  );

  const topologyDirs = readTopologyDirectories(arch);
  const routesByFeature = collectRoutesByFeature(arch, expandedSpec);
  // The route list names a path only; the contract knows whether it is a GET, a POST or both. The feature's own
  // contracts say it; only a feature with none goes by what others declare on the path.
  const methodsOf = (route: string, featureId: string): string[] => {
    if (!route.startsWith("/")) return [route];
    const onPath = arch.nodes.filter(
      (node) => node.kind === "contract" && node.status === "active" && typeof node.fields.method === "string" && realHttpRoute(node.fields, node.text) === route,
    );
    const own = onPath.filter((node) => (node.fields.producer ?? node.fields.feature) === featureId);
    const declared = (own.length > 0 ? own : onPath).map((node) => `${String(node.fields.method).toUpperCase()} ${route}`);
    return declared.length > 0 ? [...new Set(declared)] : [route];
  };
  // When a web project's architecture explicitly assigns page routes to specific features, an
  // endpoint-only helper/service feature with no screen routes of its own should stay an "api"
  // surface instead of getting a synthetic /<slug> page fabricated during wave architecture.
  const anyFeatureHasScreens = featureNodes.some(
    (node) => (routesByFeature.get(node.id)?.screens.length ?? 0) > 0,
  );

  const features: PlanningFeatureSpec[] =
    featureNodes.length > 0
      ? featureNodes.map((node, index) => {
          const slug =
            node.id
              .replace(/^F-/, "")
              .toLowerCase()
              .replace(/[^a-z0-9-]+/g, "-") || `feat-${index + 1}`;
          const featureRoutes = routesByFeature.get(node.id);
          const endpoints = [...new Set((featureRoutes?.endpoints ?? []).flatMap((route) => methodsOf(route, node.id)))].map((route, epIdx) =>
            buildPlannedEndpoint(slug, route, epIdx),
          );
          const screenPaths = featureRoutes?.screens ?? [];
          const writePaths = buildFeatureWritePaths(slug, topologyDirs);
          const names = readFeatureRouteNames(node.fields);
          const featureSurface: PlanningFeatureSpec["surface"] =
            surface === "web" && anyFeatureHasScreens && screenPaths.length === 0 && endpoints.length > 0
              ? "api"
              : surface;
          return {
            id: node.id,
            slug,
            title: node.title,
            dependsOn: dependsMap.get(node.id) ?? [],
            verticalSlice: rootFeatureIds.size > 0 ? rootFeatureIds.has(node.id) : index === 0,
            surface: featureSurface,
            ...(endpoints.length > 0 ? { endpoints } : {}),
            ...(screenPaths.length > 0 ? { routeHints: screenPaths } : {}),
            ...(names.length > 0 ? { names } : {}),
            writePaths,
          };
        })
      : [
          {
            id: "F-Core",
            slug: "core",
            title: expandedSpec.title,
            dependsOn: [],
            verticalSlice: true,
            surface,
            writePaths: buildFeatureWritePaths("core", topologyDirs),
          },
        ];

  const defaultFeature = features[0]!;
  const ownerByReq = new Map<string, string>();
  for (const [featureId, reqIds] of implementsMap.entries()) {
    for (const reqId of reqIds) ownerByReq.set(reqId, featureId);
  }

  const archReqs = buildArchitectureRequirements(expandedSpec, negativeConstraints);
  const requirements: PlanningRequirementSpec[] = archReqs.map((req, index) => {
    const featureId = ownerByReq.get(req.id) ?? features[index % features.length]!.id;
    const ownerFeature = features.find((f) => f.id === featureId);
    const featSlug = ownerFeature?.slug ?? defaultFeature.slug ?? "core";
    const featSurface = ownerFeature?.surface ?? surface;
    const apiEntry = ownerFeature?.endpoints?.[0]
      ? `${ownerFeature.endpoints[0].method} ${ownerFeature.endpoints[0].path}`
      : `GET /api/${featSlug}`;
    return {
      id: req.id,
      featureId,
      title: req.title,
      ears: req.text,
      oracleSketch: req.sketch ?? `Verify ${req.title} succeeds under ${req.id}.`,
      touches:
        featSurface === "api"
          ? ["route"]
          : expandedSpec.touches.length > 0
            ? [...expandedSpec.touches]
            : ["interactive_ui"],
      kind: featSurface === "cli" || featSurface === "api" ? "api" : "ui",
      entryPoint:
        featSurface === "cli"
          ? `cli:${featSlug}`
          : featSurface === "api"
            ? apiEntry
            : "role=main",
      // Each requirement becomes its own leaf task, so each one needs its own file: sibling leaves
      // that share a write scope are rejected by the feature planner's collision policy.
      files: [`src/${featSlug}/${requirementFileToken(req.id)}.ts`],
    };
  });

  // Ensure every active feature has at least one requirement so FeaturePlanningSession succeeds cleanly.
  for (const feature of features) {
    if (!requirements.some((r) => r.featureId === feature.id)) {
      const slug = feature.slug ?? "core";
      const featSurface = feature.surface ?? surface;
      const apiEntry = feature.endpoints?.[0]
        ? `${feature.endpoints[0].method} ${feature.endpoints[0].path}`
        : `GET /api/${slug}`;
      requirements.push({
        id: `REQ-${feature.id}`,
        featureId: feature.id,
        title: `${feature.title} primary behavior`,
        ears: `When ${feature.title} is invoked, the system shall complete the operation and surface status.`,
        oracleSketch: `Verify ${feature.title} primary behavior passes.`,
        touches:
          featSurface === "api"
            ? ["route"]
            : expandedSpec.touches.length > 0
              ? [...expandedSpec.touches]
              : ["interactive_ui"],
        kind: featSurface === "cli" || featSurface === "api" ? "api" : "ui",
        entryPoint:
          featSurface === "cli"
            ? `cli:${slug}`
            : featSurface === "api"
              ? apiEntry
              : "role=main",
        files: [`src/${slug}/index.ts`],
      });
    }
  }

  const contracts: PlanningContractSpec[] = arch.nodes
    .filter((node) => node.kind === "contract" && node.status === "active")
    .map((node) =>
      planningContractFromNode(node, featureIdSet, defaultFeature.id, features, topologyDirs),
    )
    // "No session" is a decision, not something to build: a task given it writes a function that always says ok.
    .filter((contract) => !nothingToBuild(contract));

  const entities: PlanningEntitySpec[] = arch.nodes
    .filter(
      (node) =>
        node.kind === "arch_node" && node.fields.arch_role === "entity" && node.status === "active",
    )
    .map((node) => planningEntityFromNode(node, featureIdSet, defaultFeature.id));

  return { features, requirements, contracts, entities };
}

function toPascalCase(raw: string): string {
  return raw
    .split(/[^a-zA-Z0-9]+/)
    .filter((p) => p.length > 0)
    .map((p) => `${p.slice(0, 1).toUpperCase()}${p.slice(1)}`)
    .join("");
}

function readTopologyDirectories(arch: ArchitectureStageAccepted): readonly string[] {
  const dirs: string[] = [];
  const topologyNode = arch.nodes.find(
    (node) =>
      node.kind === "arch_node" &&
      (node.id === "arch:topology" || node.fields.arch_role === "topology"),
  );
  const rawDirs = topologyNode?.fields.directories;
  if (Array.isArray(rawDirs)) {
    for (const entry of rawDirs) {
      if (typeof entry === "string" && entry.trim().length > 0) dirs.push(entry.trim());
    }
  }
  const skeleton = (
    arch.synthesis as { skeleton?: { topology?: { directories?: unknown } } } | undefined
  )?.skeleton;
  if (Array.isArray(skeleton?.topology?.directories)) {
    for (const entry of skeleton.topology.directories) {
      if (typeof entry === "string" && entry.trim().length > 0 && !dirs.includes(entry.trim())) {
        dirs.push(entry.trim());
      }
    }
  }
  return dirs;
}

function readFeatureRouteNames(fields: Readonly<Record<string, unknown>>): NonNullable<PlanningFeatureSpec["names"]> {
  const names = fields.names;
  if (!Array.isArray(names)) return [];
  const out: NonNullable<PlanningFeatureSpec["names"]>[number][] = [];
  for (const entry of names) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if ((record.kind !== "page_route" && record.kind !== "http_route") || typeof record.value !== "string") continue;
    const method = record.method === null ? null : typeof record.method === "string" ? record.method : undefined;
    out.push({
      kind: record.kind,
      value: record.value,
      ...(method !== undefined ? { method } : {}),
    });
  }
  return out;
}

function collectRoutesByFeature(
  arch: ArchitectureStageAccepted,
  expandedSpec: ExpandedSpecArtifact,
): Map<string, { readonly endpoints: string[]; readonly screens: string[] }> {
  const result = new Map<string, { endpoints: string[]; screens: string[] }>();
  const ensure = (featureId: string): { endpoints: string[]; screens: string[] } => {
    let bucket = result.get(featureId);
    if (!bucket) {
      bucket = { endpoints: [], screens: [] };
      result.set(featureId, bucket);
    }
    return bucket;
  };
  const pushRoute = (featureId: string, kind: string, value: string): void => {
    const cleaned = value.trim();
    if (!cleaned) return;
    const bucket = ensure(featureId);
    const isApi = /api_route|http_route|endpoint/i.test(kind) || /^\/?api\b/i.test(cleaned);
    if (isApi) {
      if (!bucket.endpoints.includes(cleaned)) bucket.endpoints.push(cleaned);
    } else {
      // Hash-style SPA routes (`#/list`, `#/about`) are valid UI routes; normalize to `/list` so
      // ScreenSpecGenerator (`screens[].route must be a path starting with /`) accepts them.
      const normalizedScreen = cleaned.replace(/^#/, "").split(/\s+/)[0] ?? "";
      const screenPath = normalizedScreen.startsWith("/") ? normalizedScreen : `/${normalizedScreen}`;
      if (screenPath.length > 0 && !bucket.screens.includes(screenPath)) bucket.screens.push(screenPath);
    }
  };

  for (const node of arch.nodes) {
    if (node.kind !== "feature" || node.status !== "active") continue;
    const names = node.fields.names;
    if (Array.isArray(names)) {
      for (const entry of names) {
        if (!entry || typeof entry !== "object") continue;
        const kind =
          typeof (entry as { kind?: unknown }).kind === "string"
            ? (entry as { kind: string }).kind
            : "";
        const value =
          typeof (entry as { value?: unknown }).value === "string"
            ? (entry as { value: string }).value
            : "";
        pushRoute(node.id, kind, value);
      }
    }
  }

  const skeleton = (
    arch.synthesis as
      | { skeleton?: { routes?: readonly { owner?: string; kind?: string; value?: string }[] } }
      | undefined
  )?.skeleton;
  if (Array.isArray(skeleton?.routes)) {
    for (const route of skeleton.routes) {
      if (typeof route.owner === "string" && typeof route.value === "string") {
        pushRoute(route.owner, typeof route.kind === "string" ? route.kind : "", route.value);
      }
    }
  }

  const firstFeatureId =
    arch.nodes.find((n) => n.kind === "feature" && n.status === "active")?.id ?? "F-Core";
  for (const decision of expandedSpec.decisions) {
    if (decision.criterionId.startsWith("endpoint.")) {
      pushRoute(firstFeatureId, "endpoint", decision.value);
    } else if (decision.criterionId.startsWith("screen.")) {
      pushRoute(firstFeatureId, "ui_route", decision.value);
    }
  }

  return result;
}

/** The one directory a feature writes under, decided by the locked `arch:topology` directories. */
export function featureRootFor(slug: string, topologyDirs: readonly string[]): string {
  const normalized = topologyDirs.map((dir) => dir.replace(/\\/g, "/"));
  return normalized.find((dir) => dir.includes("src/features"))
    ? `src/features/${slug}`
    : `src/${slug}`;
}

function buildFeatureWritePaths(slug: string, topologyDirs: readonly string[]): string[] {
  return [`${featureRootFor(slug, topologyDirs)}/**`];
}

export function planningContractFromNode(
  node: {
    readonly id: string;
    readonly title: string;
    readonly text: string;
    readonly fields: Record<string, unknown>;
  },
  featureIdSet: ReadonlySet<string>,
  fallbackFeatureId: string,
  features: readonly { readonly id: string; readonly slug?: string }[],
  topologyDirs: readonly string[],
): PlanningContractSpec {
  const owner =
    typeof node.fields.owner === "string" && featureIdSet.has(node.fields.owner)
      ? node.fields.owner
      : fallbackFeatureId;
  const slug = node.id
    .replace(/^contract:/, "")
    .replace(/[^a-z0-9-]+/gi, "-")
    .toLowerCase();
  const ownerSlug = (
    features.find((feature) => feature.id === owner)?.slug ?? owner.replace(/^F-/, "")
  ).toLowerCase();
  const schemaText =
    typeof node.fields.schema_text === "string" && node.fields.schema_text.length > 0
      ? node.fields.schema_text
      : node.text;
  const route = realHttpRoute(node.fields, schemaText);
  const declaredMethod =
    typeof node.fields.method === "string" ? node.fields.method.toUpperCase() : undefined;
  const method =
    declaredMethod ??
    route.match(/^(GET|POST|PUT|PATCH|DELETE)\b/)?.[1] ??
    schemaText.match(/\b(GET|POST|PUT|PATCH|DELETE)\s+\//)?.[1];
  const usesFeatures = topologyDirs.some((dir) => dir.replace(/\\/g, "/").includes("src/features"));
  const platform = owner === "phase0-foundation" || owner === "F-Platform";
  const entryPoint = platform
    ? `src/core/contracts/${slug}.ts`
    : usesFeatures
      ? `src/features/${ownerSlug}/contracts/${slug}.ts`
      : `src/${ownerSlug}/contracts/${slug}.ts`;
  return {
    id: node.id,
    featureId: owner,
    title: node.title,
    entryPoint,
    schemaName: toPascalCase(slug || "Contract"),
    route,
    schemaText,
    ...(method ? { method } : {}),
    ...(Array.isArray(node.fields.consumers)
      ? {
          consumers: node.fields.consumers.filter(
            (item): item is string => typeof item === "string",
          ),
        }
      : {}),
    ...(typeof node.fields.response_type === "string"
      ? { responseType: node.fields.response_type }
      : {}),
    ...(typeof node.fields.request_type === "string"
      ? { requestType: node.fields.request_type }
      : {}),
    ...(readContractStatuses(node.fields.statuses).length > 0
      ? { statuses: readContractStatuses(node.fields.statuses) }
      : {}),
  };
}

/** A contract with no route that takes nothing and answers nothing. */
export function nothingToBuild(contract: { readonly route: string; readonly requestType?: string; readonly responseType?: string }): boolean {
  const none = (value: string | undefined): boolean => /^(?:none)?$/i.test((value ?? "").trim());
  return contract.route.trim() === "" && contract.requestType !== undefined && none(contract.requestType) && none(contract.responseType);
}

function readContractStatuses(
  value: unknown,
): { code: number; errorCode?: string; when: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    if (typeof record.code !== "number" || typeof record.when !== "string") return [];
    return [
      {
        code: record.code,
        ...(typeof record.error_code === "string" ? { errorCode: record.error_code } : {}),
        when: record.when,
      },
    ];
  });
}

export function planningEntityFromNode(
  node: { readonly id: string; readonly title: string; readonly fields: Record<string, unknown> },
  featureIdSet: ReadonlySet<string>,
  fallbackFeatureId: string,
): PlanningEntitySpec {
  const owner =
    typeof node.fields.owner === "string" && featureIdSet.has(node.fields.owner)
      ? node.fields.owner
      : fallbackFeatureId;
  const columns = Array.isArray(node.fields.columns)
    ? node.fields.columns.flatMap((column) => {
        if (!column || typeof column !== "object") return [];
        const record = column as Record<string, unknown>;
        if (typeof record.name !== "string" || typeof record.type !== "string") return [];
        // The rest (unique, default, enum, references) stays: this copy is saved over the architect's own.
        return [{ ...record, name: record.name, type: record.type, nullable: record.nullable !== false }];
      })
    : [];
  return {
    id: node.id,
    featureId: owner,
    title: typeof node.fields.table === "string" ? node.fields.table : node.title,
    touches: deriveEntityTouches(
      typeof node.fields.table === "string" ? node.fields.table : node.title,
      columns,
    ),
    ...(typeof node.fields.table === "string" ? { table: node.fields.table } : {}),
    ...(typeof node.fields.first_row === "string" ? { firstRow: node.fields.first_row } : {}),
    ...(columns.length > 0 ? { columns } : {}),
    ...(Array.isArray(node.fields.relations) ? { relations: node.fields.relations } : {}),
  };
}

export function deriveEntityTouches(
  table: string,
  columns: readonly { readonly name: string }[],
): string[] {
  const haystack = `${table} ${columns.map((column) => column.name).join(" ")}`.toLowerCase();
  const tags = new Set<string>(["migration"]);
  if (/email|address|phone|name|ip\b/.test(haystack)) tags.add("personal_data");
  if (/token|password|secret|hash|session/.test(haystack)) {
    tags.add("credentials");
    tags.add("authn");
  }
  if (/cents|price|order|refund|payment|stripe|budget/.test(haystack)) tags.add("money");
  if (/user|owner|shopper/.test(haystack)) tags.add("user_content");
  return [...tags];
}

function realHttpRoute(fields: Record<string, unknown>, schemaText: string): string {
  const names = Array.isArray(fields.names) ? fields.names : [];
  for (const name of names) {
    if (!name || typeof name !== "object") continue;
    const record = name as Record<string, unknown>;
    if (
      record.kind === "http_route" &&
      typeof record.value === "string" &&
      record.value.startsWith("/")
    )
      return record.value;
  }
  if (typeof fields.route === "string") {
    const trimmed = fields.route.trim();
    if (trimmed.startsWith("/")) return trimmed;
    const routeMatch = trimmed.match(/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S+)$/i);
    if (routeMatch?.[1]) return routeMatch[1];
  }
  const match = schemaText.match(/\b(?:GET|POST|PUT|PATCH|DELETE)\s+(\/\S+)/);
  return match?.[1] ?? "";
}

function buildPlannedEndpoint(
  slug: string,
  rawRoute: string,
  index: number,
): NonNullable<PlanningFeatureSpec["endpoints"]>[number] {
  const cleaned = rawRoute.trim();
  const methodMatch = /^(GET|POST|PUT|PATCH|DELETE)\s+(.+)$/i.exec(cleaned);
  const method = (methodMatch?.[1]?.toUpperCase() ?? "GET") as
    "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  const routePath = (methodMatch?.[2] ?? cleaned).trim();
  const normalizedPath = routePath.startsWith("/") ? routePath : `/${routePath}`;
  return {
    id: `EP-${slug}-${String(index + 1)}`,
    method,
    path: normalizedPath,
    request: method === "GET" ? "{ }" : `${toPascalCase(slug || "Feature")}Request`,
    response: `${toPascalCase(slug || "Feature")}Response`,
    errors: ["400", "500"],
  };
}
