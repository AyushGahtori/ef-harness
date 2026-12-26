/**
 * The one address that says whether someone is signed in. The menu and the pages for signed-in people need it; without
 * it a task invents a flag in the browser that nobody sets. Added by code where the design has a sign-in and none.
 */
import { navPlan, navScreens, sessionRead, signInContract } from "./nav.js";
import type { ContractSpec, SystemSkeleton } from "./types.js";

export function withSessionRead(skeleton: SystemSkeleton): SystemSkeleton {
  const nav = navPlan(navScreens(skeleton.screens ?? []), skeleton.contracts);
  if (skeleton.auth.model === "none" || !nav.pages.some((page) => page.signedIn) || sessionRead(skeleton.contracts) !== undefined) return skeleton;
  const signIn = signInContract(skeleton.contracts) as ContractSpec | undefined;
  if (signIn === undefined || signIn.route === undefined) return skeleton;
  const taken = (route: string): boolean => skeleton.contracts.some((item) => item.method === "GET" && item.route === route);
  const beside = /session/i.test(signIn.route) ? signIn.route : signIn.route.replace(/[^/]+\/?$/, "session");
  const route = taken(beside) ? "/api/session-state" : beside;
  const contract: ContractSpec = {
    id: "contract:session-read",
    producer: signIn.producer,
    consumers: [signIn.producer],
    schema: `GET ${route} says whether the person asking is signed in`,
    method: "GET",
    route,
    response_type: "{ signedIn: boolean }",
    statuses: [{ code: 200, when: "always; signedIn is false without a valid session" }],
  };
  const routes = skeleton.routes.some((item) => item.kind === "http_route")
    ? [...skeleton.routes, { kind: "http_route" as const, value: route, owner: signIn.producer }]
    : skeleton.routes;
  return { ...skeleton, contracts: [...skeleton.contracts, contract], routes };
}
