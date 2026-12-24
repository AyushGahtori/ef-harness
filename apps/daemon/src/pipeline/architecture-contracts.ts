/**
 * Deterministic contract stubs for http routes the architecture named and no contract owns.
 * Page routes are not contracted. An existing contract (same method and path) is never copied.
 */
import { routeMatches, type SystemArchGraphNode } from "@ef-harness/planner";

export interface RouteName {
  readonly kind: string;
  readonly value: string;
  /** Null when the name has no method. Absent is treated the same: default GET. */
  readonly method?: string | null;
}

export interface DerivedContract {
  readonly id: string;
  readonly featureId: string;
  readonly route: string;
  readonly method: string;
  readonly path: string;
  readonly requestType: "unknown";
  readonly responseType: "unknown";
  readonly consumers: readonly [];
  readonly origin: "derived";
}

export interface ExistingContractRoute {
  readonly id: string;
  readonly route: string;
  readonly method?: string | undefined;
}

const METHOD_PATH = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S+)$/i;

/** A name's method field wins. A method written into the value (`POST /api/x`) wins next. Otherwise GET. */
export function methodAndPath(name: RouteName): { method: string; path: string } | null {
  const trimmed = name.value.trim();
  const embedded = METHOD_PATH.exec(trimmed);
  if (embedded?.[1] !== undefined && embedded[2] !== undefined) {
    return { method: embedded[1].toUpperCase(), path: stripSlash(embedded[2]) };
  }
  if (!trimmed.startsWith("/")) return null;
  const field = name.method;
  const method = typeof field === "string" && field.trim().length > 0 ? field.trim().toUpperCase() : "GET";
  return { method, path: stripSlash(trimmed) };
}

function stripSlash(path: string): string {
  if (path.length > 1 && path.endsWith("/")) return path.replace(/\/+$/, "");
  return path.length > 0 ? path : "/";
}

export function contractPathSlug(path: string): string {
  const slug = path.replace(/^\//, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "root";
}

export function derivedContractId(featureId: string, method: string, path: string): string {
  return `contract:${featureId}:${method}-${contractPathSlug(path)}`;
}

function splitExisting(contract: ExistingContractRoute): { method: string; path: string } | null {
  return methodAndPath({ kind: "http_route", value: contract.route, method: contract.method ?? null });
}

function matchesExisting(
  existing: readonly ExistingContractRoute[],
  method: string,
  path: string,
  matches: (pattern: string, actual: string) => boolean,
): boolean {
  for (const contract of existing) {
    const split = splitExisting(contract);
    if (split === null) continue;
    if (split.method !== method) continue;
    if (split.path === path || matches(split.path, path) || matches(path, split.path)) return true;
  }
  return false;
}

/** The path with every parameter spelled the same: `/tasks/:id` and `/tasks/{taskId}` are one path. */
function samePath(path: string): string {
  return path.replace(/:[A-Za-z_]\w*|\{[^}/]+\}|\[[^\]/]+\]/g, ":");
}

/** True when the name says no method. The GET it is given is then a guess, not something the architecture asked for. */
function methodIsGuessed(name: RouteName): boolean {
  return !METHOD_PATH.test(name.value.trim()) && !(typeof name.method === "string" && name.method.trim().length > 0);
}

/**
 * One stub per active feature http_route that no contract already covers.
 * `matches` is `routeMatches` from the planner. Page routes are ignored.
 */
export function derivedHttpContracts(args: {
  readonly features: readonly { readonly id: string; readonly names: readonly RouteName[] }[];
  readonly existing: readonly ExistingContractRoute[];
  readonly matches?: (pattern: string, actual: string) => boolean;
}): DerivedContract[] {
  const matches = args.matches ?? routeMatches;
  const seen = new Set(args.existing.map((contract) => contract.id));
  const covered: ExistingContractRoute[] = [...args.existing];
  const added: DerivedContract[] = [];
  for (const feature of args.features) {
    for (const name of feature.names) {
      if (name.kind !== "http_route") continue;
      const split = methodAndPath(name);
      if (split === null) continue;
      const id = derivedContractId(feature.id, split.method, split.path);
      if (seen.has(id) || matchesExisting(covered, split.method, split.path, matches)) continue;
      // `/tasks/:id/restore` with a POST contract is that contract, not a GET nobody planned.
      if (methodIsGuessed(name) && covered.some((contract) => samePath(splitExisting(contract)?.path ?? "") === samePath(split.path))) continue;
      const contract: DerivedContract = {
        id,
        featureId: feature.id,
        route: `${split.method} ${split.path}`,
        method: split.method,
        path: split.path,
        requestType: "unknown",
        responseType: "unknown",
        consumers: [],
        origin: "derived",
      };
      added.push(contract);
      seen.add(id);
      covered.push({ id, route: contract.route, method: contract.method });
    }
  }
  return added;
}

function routeNamesOf(node: SystemArchGraphNode): RouteName[] {
  const names = node.fields.names;
  if (!Array.isArray(names)) return [];
  const out: RouteName[] = [];
  for (const entry of names) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.kind !== "string" || typeof record.value !== "string") continue;
    const method = record.method === null ? null : typeof record.method === "string" ? record.method : undefined;
    out.push({
      kind: record.kind,
      value: record.value,
      ...(method !== undefined ? { method } : {}),
    });
  }
  return out;
}

function existingFromNodes(nodes: readonly SystemArchGraphNode[]): ExistingContractRoute[] {
  const out: ExistingContractRoute[] = [];
  for (const node of nodes) {
    if (node.kind !== "contract" || node.status !== "active") continue;
    const route = typeof node.fields.route === "string" ? node.fields.route : "";
    const method = typeof node.fields.method === "string" ? node.fields.method : undefined;
    if (route.length === 0 && method === undefined) continue;
    out.push({
      id: node.id,
      route: route.length > 0 ? route : "/",
      ...(method !== undefined ? { method } : {}),
    });
  }
  return out;
}

export function contractNodeFor(contract: DerivedContract): SystemArchGraphNode {
  return {
    id: contract.id,
    kind: "contract",
    version: 1,
    title: contract.route,
    text: "",
    status: "active",
    feature: contract.featureId,
    basis: "derived",
    fields: {
      owner: contract.featureId,
      route: contract.route,
      method: contract.method,
      request_type: contract.requestType,
      response_type: contract.responseType,
      requestType: contract.requestType,
      responseType: contract.responseType,
      consumers: [],
      origin: contract.origin,
      // Do not duplicate `names: [{ kind: "http_route", value: contract.path }]` here: the owning feature node
      // already claims that logical name in the `names` table (PRIMARY KEY (kind, value)), matching `persist-skeleton.ts`.
    },
  };
}

/** Graph nodes plus any new derived contract nodes. Existing contracts are left as they are. */
export function withDerivedContracts(
  nodes: readonly SystemArchGraphNode[],
  matches?: (pattern: string, actual: string) => boolean,
): { readonly nodes: SystemArchGraphNode[]; readonly added: DerivedContract[] } {
  const features = nodes
    .filter((node) => node.kind === "feature" && node.status === "active")
    .map((node) => ({ id: node.id, names: routeNamesOf(node) }));
  const added = derivedHttpContracts({ features, existing: existingFromNodes(nodes), ...(matches !== undefined ? { matches } : {}) });
  if (added.length === 0) return { nodes: [...nodes], added };
  return { nodes: [...nodes, ...added.map(contractNodeFor)], added };
}
