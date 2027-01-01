/**
 * What every design was made to have and this app does not need, taken out by structure, never by a word in a
 * text: the sign-in where nobody signs in, and a feature that serves no capability and owns nothing.
 */
import { PHASE0_FOUNDATION, type SystemSkeleton } from "./types.js";

/** The contract the schema asks a design with a sign-in to name. */
const AUTH_CONTRACT = "contract:auth-session";

function withoutContracts(skeleton: SystemSkeleton, gone: ReadonlySet<string>): SystemSkeleton {
  const keep = (id: string): boolean => !gone.has(id);
  // Its route goes too: a route listed for a feature would keep that feature alive.
  const paths = new Set(skeleton.contracts.filter((contract) => !keep(contract.id)).map((contract) => contract.route));
  return {
    ...skeleton,
    contracts: skeleton.contracts.filter((contract) => keep(contract.id)),
    routes: skeleton.routes.filter((route) => route.kind !== "http_route" || !paths.has(route.value)),
    seams: skeleton.seams.filter((seam) => keep(seam.contract_id)),
    ...(skeleton.screens ? { screens: skeleton.screens.map((screen) => ({ ...screen, calls: screen.calls.filter(keep) })) } : {}),
    ...(skeleton.flows
      ? {
          flows: skeleton.flows.map((flow) => ({
            ...flow,
            steps: flow.steps.map((step) => {
              if (step.contract === undefined || keep(step.contract)) return step;
              return Object.fromEntries(Object.entries(step).filter(([key]) => key !== "contract")) as Omit<typeof step, "contract">;
            }),
          })),
        }
      : {}),
  };
}

/** Nobody signs in: no page is behind a sign-in, whatever its address or the draft says. */
export function openScreens(skeleton: SystemSkeleton): SystemSkeleton {
  return skeleton.screens ? { ...skeleton, screens: skeleton.screens.map((screen) => ({ ...screen, signed_in: false })) } : skeleton;
}

export function withoutSignIn(skeleton: SystemSkeleton): SystemSkeleton {
  const reason = skeleton.auth.model === "none" ? skeleton.auth.session : "No actor of the product plan signs in.";
  const gone = new Set([AUTH_CONTRACT, skeleton.auth.contract_id].filter((id) => id !== ""));
  return { ...openScreens(withoutContracts(skeleton, gone)), auth: { model: "none", tenant: "none", session: reason, contract_id: "" } };
}

/** Its requirements (rules and qualities) go to a feature that serves a capability; the setup is there for the rest. */
export function withoutEmptyFeatures(skeleton: SystemSkeleton): SystemSkeleton {
  const serves = (feature: SystemSkeleton["feature_map"][number]): boolean => feature.requirements.some((id) => id.startsWith("CAP-"));
  const has = new Set([
    ...skeleton.entities.map((entity) => entity.owner),
    ...skeleton.contracts.map((contract) => contract.producer),
    ...(skeleton.screens ?? []).map((screen) => screen.owner),
    ...skeleton.routes.map((route) => route.owner),
    ...skeleton.events.map((event) => event.owner),
  ]);
  const empty = skeleton.feature_map.filter((feature) => !serves(feature) && feature.owns.length === 0 && !has.has(feature.id));
  const heir = skeleton.feature_map.find(serves);
  if (heir === undefined || empty.length === 0) return skeleton;
  const gone = new Set(empty.map((feature) => feature.id));
  const left = empty.flatMap((feature) => feature.requirements);
  const stays = (id: string): boolean => !gone.has(id);
  const dependsOn = new Map(skeleton.feature_map.map((feature) => [feature.id, feature.depends_on]));
  // What depended on a removed feature now depends on what that one depended on.
  const handedOn = (ids: readonly string[], seen: Set<string> = new Set()): string[] =>
    ids.flatMap((id) => {
      if (stays(id)) return [id];
      if (seen.has(id)) return [];
      seen.add(id);
      return handedOn(dependsOn.get(id) ?? [], seen);
    });
  return {
    ...skeleton,
    feature_map: skeleton.feature_map
      .filter((feature) => stays(feature.id))
      .map((feature) => ({
        ...feature,
        depends_on: [...new Set(handedOn(feature.depends_on))].filter((id) => id !== feature.id),
        requirements: feature.id === heir.id ? [...new Set([...feature.requirements, ...left])] : feature.requirements,
      })),
    contracts: skeleton.contracts.map((contract) => ({ ...contract, consumers: contract.consumers.filter(stays) })),
    seams: skeleton.seams.filter((seam) => stays(seam.from) && stays(seam.to)),
    risks: skeleton.risks.map((risk) => (risk.owner_feature === undefined || stays(risk.owner_feature) ? risk : { ...risk, owner_feature: PHASE0_FOUNDATION })),
  };
}
