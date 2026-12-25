/**
 * A feature is an area with its own data or its own pages. One that owns no table and only works on what another
 * feature owns (a verb of it, or a page of it) is part of that feature. Judged by routes and table names only.
 */
interface Feature {
  readonly id: string;
  readonly depends_on: readonly string[];
  readonly requirements: readonly string[];
  readonly owns?: readonly string[];
}

export interface Design {
  readonly feature_map: readonly Feature[];
  readonly entities: readonly { readonly id: string; readonly table: string; readonly owner: string }[];
  readonly contracts: readonly { readonly id: string; readonly producer: string; readonly consumers: readonly string[]; readonly route?: string }[];
  readonly screens?: readonly { readonly owner?: string; readonly calls?: readonly string[] }[];
  readonly routes?: readonly { readonly kind: string; readonly owner: string }[];
  readonly events?: readonly { readonly owner: string }[];
  readonly risks?: readonly { readonly owner_feature?: string }[];
  readonly seams?: readonly { readonly from: string; readonly to: string }[];
}

const one = (word: string): string => word.toLowerCase().replaceAll("-", "_").replace(/ies$/, "y").replace(/s$/, "");

/** The table a call works on: the last part of its path that names one. */
function tableOf(design: Design, route: string): Design["entities"][number] | undefined {
  for (const part of route.split("/").reverse()) {
    const found = design.entities.find((entity) => one(entity.table) === one(part));
    if (found) return found;
  }
  return undefined;
}

/** Feature id to the feature it belongs to. A feature with both pages and calls of its own is an area of its own. */
export function smallFeatures(design: Design): Map<string, string> {
  const into = new Map<string, string>();
  for (const feature of design.feature_map) {
    if ((feature.owns?.length ?? 0) > 0 || design.entities.some((entity) => entity.owner === feature.id)) continue;
    const calls = design.contracts.filter((contract) => contract.producer === feature.id && contract.route !== undefined);
    const screens = (design.screens ?? []).filter((screen) => screen.owner === feature.id);
    const pages = screens.length > 0 || (design.routes ?? []).some((route) => route.kind === "page_route" && route.owner === feature.id);
    if (pages && calls.length > 0) continue;
    const routes = calls.length > 0 ? calls.map((contract) => contract.route) : screens.flatMap((screen) => (screen.calls ?? []).map((id) => design.contracts.find((contract) => contract.id === id)?.route));
    const owners = new Set(routes.map((route) => (route === undefined ? undefined : tableOf(design, route)?.owner)));
    const [owner] = owners;
    if (owners.size === 1 && owner !== undefined && owner !== feature.id && design.feature_map.some((item) => item.id === owner)) into.set(feature.id, owner);
  }
  return into;
}

/** Everything the merged features had moves over; no requirement is lost, and no circle of dependencies is made. */
export function mergeFeatures<T extends Design>(design: T, into: ReadonlyMap<string, string>): T {
  if (into.size === 0) return design;
  const to = (id: string): string => into.get(id) ?? id;
  const unique = (ids: readonly string[]): string[] => [...new Set(ids)];
  const moved = <O extends { readonly owner?: string }>(item: O): O => (item.owner === undefined ? item : { ...item, owner: to(item.owner) });
  const merged = design.feature_map
    .filter((feature) => !into.has(feature.id))
    .map((feature) => {
      const parts = [feature, ...design.feature_map.filter((part) => into.get(part.id) === feature.id)];
      return {
        ...feature,
        requirements: unique(parts.flatMap((part) => part.requirements)),
        depends_on: unique(parts.flatMap((part) => part.depends_on.map(to))).filter((id) => id !== feature.id),
      };
    });
  // A circle can only go through a feature that took others in: its way back is the one dropped.
  const dependsOn = new Map(merged.map((feature) => [feature.id, feature.depends_on]));
  const reaches = (from: string, goal: string, seen: Set<string>): boolean =>
    from === goal || (!seen.has(from) && (seen.add(from), (dependsOn.get(from) ?? []).some((next) => reaches(next, goal, seen))));
  for (const home of new Set(into.values())) {
    dependsOn.set(home, (dependsOn.get(home) ?? []).filter((id) => !reaches(id, home, new Set())));
  }
  return {
    ...design,
    feature_map: merged.map((feature) => ({ ...feature, depends_on: dependsOn.get(feature.id) ?? [] })),
    contracts: design.contracts.map((contract) => ({ ...contract, producer: to(contract.producer), consumers: unique(contract.consumers.map(to)) })),
    ...(design.screens ? { screens: design.screens.map(moved) } : {}),
    ...(design.routes ? { routes: design.routes.map((route) => ({ ...route, owner: to(route.owner) })) } : {}),
    ...(design.events ? { events: design.events.map((event) => ({ ...event, owner: to(event.owner) })) } : {}),
    ...(design.risks ? { risks: design.risks.map((risk) => (risk.owner_feature === undefined ? risk : { ...risk, owner_feature: to(risk.owner_feature) })) } : {}),
    ...(design.seams ? { seams: design.seams.map((seam) => ({ ...seam, from: to(seam.from), to: to(seam.to) })).filter((seam) => seam.from !== seam.to) } : {}),
  };
}
