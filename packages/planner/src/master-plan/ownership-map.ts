/**
 * Ownership map: gives every endpoint, entity write and exported name exactly one owning feature,
 * and derives the cross-feature build-order edges (producer before consumer, entity owner before
 * reader, foundation features before everyone who uses the store, envelope or session).
 *
 * Deterministic: the same input always gives the same map, so decisions stay repeatable.
 */

export interface OwnershipFeature {
  readonly id: string;
  readonly dependsOn: readonly string[];
}

export interface OwnershipContract {
  readonly id: string;
  /** Producing feature id. */
  readonly producer: string;
  readonly consumers?: readonly string[];
  readonly route?: string;
  readonly method?: string;
  /** TypeScript or schema text; used to detect which entities a contract reads. */
  readonly schemaText?: string;
}

export interface OwnershipEntity {
  readonly id: string;
  readonly table?: string;
  /** Owning feature id. */
  readonly owner: string;
}

export interface OwnershipRoute {
  readonly route: string;
  readonly owner: string;
  readonly method?: string;
}

export interface OwnershipInput {
  readonly features: readonly OwnershipFeature[];
  readonly contracts: readonly OwnershipContract[];
  readonly entities: readonly OwnershipEntity[];
  readonly routes: readonly OwnershipRoute[];
}

export type FeatureEdgeReason = "declared" | "foundation" | "contract" | "entity";

/** `to` may only start after `from`. */
export interface FeatureEdge {
  readonly from: string;
  readonly to: string;
  readonly reason: FeatureEdgeReason;
  readonly via: string;
}

export interface OwnershipDuplicate {
  readonly kind: "route" | "entity" | "contract";
  readonly key: string;
  readonly owners: readonly string[];
}

export interface OwnershipMap {
  readonly endpointOwner: ReadonlyMap<string, string>;
  readonly entityWriter: ReadonlyMap<string, string>;
  /** Derived edges only (declared `dependsOn` stays on the features). Cycle-free with the declared ones. */
  readonly featureEdges: readonly FeatureEdge[];
  /** Derived edges dropped because they would have closed a cycle. */
  readonly skippedEdges: readonly FeatureEdge[];
  readonly foundation: {
    readonly store: readonly string[];
    readonly session: readonly string[];
  };
  readonly duplicates: readonly OwnershipDuplicate[];
}

const STORE_FEATURE = /platform|foundation|core|infra/i;
const SESSION_FEATURE = /auth|identity|session|account-?security/i;
const SESSION_CONTRACT = /session|auth|identity|whoami/i;
const STORE_CONTRACT = /store|envelope|error-?envelope|migration/i;

export function routeKey(route: string, method?: string): string {
  const trimmed = route.trim();
  if (method && !/^[A-Z]+\s/.test(trimmed)) return `${method.toUpperCase()} ${trimmed}`;
  return trimmed;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mentionsTable(text: string, table: string): boolean {
  return new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(table)}([^A-Za-z0-9_]|$)`, "i").test(text);
}

function reaches(adjacency: ReadonlyMap<string, Set<string>>, from: string, target: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === target) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of adjacency.get(current) ?? []) stack.push(next);
  }
  return false;
}

export function buildOwnershipMap(input: OwnershipInput): OwnershipMap {
  const featureIds = new Set(input.features.map((feature) => feature.id));
  const duplicates: OwnershipDuplicate[] = [];

  // Endpoints: contract routes and skeleton routes each have exactly one owner.
  const routeOwners = new Map<string, Set<string>>();
  const claimRoute = (key: string, owner: string): void => {
    if (key.length === 0 || owner.length === 0) return;
    const owners = routeOwners.get(key) ?? new Set<string>();
    owners.add(owner);
    routeOwners.set(key, owners);
  };
  for (const route of input.routes) claimRoute(routeKey(route.route, route.method), route.owner);
  for (const contract of input.contracts) {
    if (contract.route && contract.route.trim().length > 0) claimRoute(routeKey(contract.route, contract.method), contract.producer);
  }
  const endpointOwner = new Map<string, string>();
  for (const [key, owners] of [...routeOwners].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...owners].sort();
    endpointOwner.set(key, sorted[0]!);
    if (sorted.length > 1) duplicates.push({ kind: "route", key, owners: sorted });
  }

  // Contracts: one producer each.
  const contractProducers = new Map<string, Set<string>>();
  for (const contract of input.contracts) {
    const set = contractProducers.get(contract.id) ?? new Set<string>();
    set.add(contract.producer);
    contractProducers.set(contract.id, set);
  }
  for (const [id, owners] of [...contractProducers].sort(([a], [b]) => a.localeCompare(b))) {
    if (owners.size > 1) duplicates.push({ kind: "contract", key: id, owners: [...owners].sort() });
  }

  // Entities: one writer each.
  const entityOwners = new Map<string, Set<string>>();
  for (const entity of input.entities) {
    const set = entityOwners.get(entity.id) ?? new Set<string>();
    set.add(entity.owner);
    entityOwners.set(entity.id, set);
  }
  const entityWriter = new Map<string, string>();
  for (const [id, owners] of [...entityOwners].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...owners].sort();
    entityWriter.set(id, sorted[0]!);
    if (sorted.length > 1) duplicates.push({ kind: "entity", key: id, owners: sorted });
  }

  // Foundation features.
  const ownsEntities = new Set(input.entities.map((entity) => entity.owner));
  const store = new Set<string>();
  const session = new Set<string>();
  for (const feature of input.features) {
    if (STORE_FEATURE.test(feature.id)) store.add(feature.id);
    if (SESSION_FEATURE.test(feature.id)) session.add(feature.id);
  }
  for (const contract of input.contracts) {
    if (!featureIds.has(contract.producer)) continue;
    if (SESSION_CONTRACT.test(contract.id)) session.add(contract.producer);
    if (STORE_CONTRACT.test(contract.id) && !session.has(contract.producer)) store.add(contract.producer);
  }
  // A feature matching both patterns (for example "F-Account-Platform") stays a store feature only.
  for (const id of store) session.delete(id);

  // Candidate derived edges, in a fixed priority order so cycle-skipping is deterministic.
  const candidates: FeatureEdge[] = [];
  const usesStore = (id: string): boolean =>
    ownsEntities.has(id) ||
    input.contracts.some((contract) => contract.producer === id) ||
    input.routes.some((route) => route.owner === id);
  const producesRoute = (id: string): boolean =>
    input.routes.some((route) => route.owner === id) || input.contracts.some((c) => c.producer === id && (c.route ?? "").length > 0);
  const consumesSession = (id: string): boolean =>
    input.contracts.some((contract) => SESSION_CONTRACT.test(contract.id) && (contract.consumers ?? []).includes(id));

  for (const feature of input.features) {
    if (!store.has(feature.id) && usesStore(feature.id)) {
      for (const owner of [...store].sort()) candidates.push({ from: owner, to: feature.id, reason: "foundation", via: "store" });
    }
  }
  for (const feature of input.features) {
    if (store.has(feature.id) || session.has(feature.id)) continue;
    if (producesRoute(feature.id) || consumesSession(feature.id)) {
      for (const owner of [...session].sort()) candidates.push({ from: owner, to: feature.id, reason: "foundation", via: "session" });
    }
  }
  for (const owner of [...session].sort()) {
    for (const base of [...store].sort()) candidates.push({ from: base, to: owner, reason: "foundation", via: "store" });
  }
  for (const contract of [...input.contracts].sort((a, b) => a.id.localeCompare(b.id))) {
    for (const consumer of [...(contract.consumers ?? [])].sort()) {
      candidates.push({ from: contract.producer, to: consumer, reason: "contract", via: contract.id });
    }
  }
  const tableOf = (entity: OwnershipEntity): string => entity.table ?? entity.id;
  for (const contract of [...input.contracts].sort((a, b) => a.id.localeCompare(b.id))) {
    const text = `${contract.schemaText ?? ""} ${contract.id}`;
    for (const entity of [...input.entities].sort((a, b) => a.id.localeCompare(b.id))) {
      if (entity.owner !== contract.producer && mentionsTable(text, tableOf(entity))) {
        candidates.push({ from: entity.owner, to: contract.producer, reason: "entity", via: entity.id });
      }
    }
  }

  // Merge with declared dependencies without ever closing a cycle.
  const adjacency = new Map<string, Set<string>>(); // upstream -> downstream
  const addAdj = (from: string, to: string): void => {
    const set = adjacency.get(from) ?? new Set<string>();
    set.add(to);
    adjacency.set(from, set);
  };
  const declared = new Set<string>();
  for (const feature of input.features) {
    for (const dep of feature.dependsOn) {
      declared.add(`${dep}>${feature.id}`);
      addAdj(dep, feature.id);
    }
  }
  const featureEdges: FeatureEdge[] = [];
  const skippedEdges: FeatureEdge[] = [];
  const taken = new Set<string>();
  for (const edge of candidates) {
    if (edge.from === edge.to || !featureIds.has(edge.from) || !featureIds.has(edge.to)) continue;
    const key = `${edge.from}>${edge.to}`;
    if (declared.has(key) || taken.has(key)) continue;
    if (reaches(adjacency, edge.to, edge.from)) {
      skippedEdges.push(edge);
      continue;
    }
    taken.add(key);
    addAdj(edge.from, edge.to);
    featureEdges.push(edge);
  }

  return {
    endpointOwner,
    entityWriter,
    featureEdges,
    skippedEdges,
    foundation: { store: [...store].sort(), session: [...session].sort() },
    duplicates,
  };
}

/** What a feature planner is told about ownership (consumed by the widened planner input). */
export function ownershipFor(
  map: OwnershipMap,
  featureId: string,
  features: readonly OwnershipFeature[],
): {
  readonly ownedEndpoints: readonly string[];
  readonly ownedEntities: readonly string[];
  readonly upstreamFeatures: readonly string[];
} {
  const declared = features.find((feature) => feature.id === featureId)?.dependsOn ?? [];
  const derived = map.featureEdges.filter((edge) => edge.to === featureId).map((edge) => edge.from);
  return {
    ownedEndpoints: [...map.endpointOwner].filter(([, owner]) => owner === featureId).map(([key]) => key).sort(),
    ownedEntities: [...map.entityWriter].filter(([, owner]) => owner === featureId).map(([key]) => key).sort(),
    upstreamFeatures: [...new Set([...declared, ...derived])].sort(),
  };
}

/** Declared dependencies plus derived edges, per feature, ready for the wave builder. */
export function mergeFeatureEdges<T extends { readonly id: string; readonly dependsOn: readonly string[] }>(
  features: readonly T[],
  edges: readonly { readonly from: string; readonly to: string }[],
): T[] {
  const ids = new Set(features.map((feature) => feature.id));
  return features.map((feature) => {
    const extra = edges
      .filter((edge) => edge.to === feature.id && ids.has(edge.from) && edge.from !== feature.id)
      .map((edge) => edge.from);
    const dependsOn = [...new Set([...feature.dependsOn, ...extra])];
    return dependsOn.length === feature.dependsOn.length ? feature : { ...feature, dependsOn };
  });
}
