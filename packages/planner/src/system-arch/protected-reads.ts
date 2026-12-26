/**
 * A read that only signed-in pages call answers 401 without a sign-in, and its contract says so: the finished app is
 * asked exactly those addresses as a stranger (apps/daemon exposure-check).
 */
import { signInRule } from "../views-export/gold-plans/route-use.js";
import { navPlan } from "./nav.js";
import type { ContractSpec, SystemSkeleton } from "./types.js";

export function openReads(skeleton: Pick<SystemSkeleton, "screens" | "contracts"> & Partial<Pick<SystemSkeleton, "auth">>): ContractSpec[] {
  const screens = skeleton.screens ?? [];
  if (screens.length === 0 || skeleton.auth?.model === "none") return [];
  const signed = new Set(navPlan(screens, skeleton.contracts).pages.filter((page) => page.signedIn).map((page) => page.route));
  return skeleton.contracts.filter((contract) => {
    if (String(contract.method).toUpperCase() !== "GET") return false;
    const callers = screens.filter((screen) => screen.calls.some((call) => call === contract.id || call === `${contract.method ?? ""} ${contract.route ?? ""}`));
    return callers.length > 0 && callers.every((screen) => signed.has(screen.route)) && !(contract.statuses ?? []).some((status) => status.code === 401);
  });
}

export const REFUSED_READ = { code: 401, error_code: "UNAUTHORIZED", when: "without a sign-in" } as const;

export function withRefusedReads(skeleton: SystemSkeleton): SystemSkeleton {
  const open = new Set(openReads(skeleton).map((contract) => contract.id));
  if (open.size === 0) return skeleton;
  return { ...skeleton, contracts: skeleton.contracts.map((contract) => (open.has(contract.id) ? { ...contract, statuses: [...(contract.statuses ?? []), REFUSED_READ] } : contract)) };
}

const IN_OR_OUT = /sign-?(?:in|out|up)|log-?(?:in|out)|register|set-?up|password|session/i;

/**
 * A page open to anyone is no caller of what only signed-in people may do. Its call goes, where a signed-in page calls
 * the same or one of the same feature can take it; where there is none, nothing tells which side is wrong.
 */
export function withCallersThatCan(skeleton: SystemSkeleton): SystemSkeleton {
  const screens = skeleton.screens ?? [];
  if (screens.length === 0 || skeleton.auth.model === "none") return skeleton;
  const nav = navPlan(screens, skeleton.contracts);
  const signed = new Set(nav.pages.filter((page) => page.signedIn).map((page) => page.route));
  if (signed.size === 0) return skeleton;
  const open = new Set(nav.pages.filter((page) => !page.signedIn && !nav.entrances.includes(page.route)).map((page) => page.route));
  let calls = screens.map((screen) => [...screen.calls]);
  let changed = false;
  for (const contract of skeleton.contracts) {
    if (IN_OR_OUT.test(contract.route ?? "") || signInRule({ statuses: (contract.statuses ?? []).map((one) => ({ code: one.code, errorCode: one.error_code ?? "", when: one.when })) }) !== "signed in") continue;
    const names = [contract.id, `${contract.method ?? ""} ${contract.route ?? ""}`];
    const makes = (index: number): boolean => calls[index]!.some((call) => names.includes(call));
    const strangers = screens.flatMap((screen, index) => (open.has(screen.route) && makes(index) ? [index] : []));
    if (strangers.length === 0) continue;
    if (!screens.some((screen, index) => signed.has(screen.route) && makes(index))) {
      const taker = screens.findIndex((screen) => signed.has(screen.route) && screen.owner === contract.producer);
      if (taker < 0) continue;
      calls[taker]!.push(contract.id);
    }
    calls = calls.map((list, index) => (strangers.includes(index) ? list.filter((call) => !names.includes(call)) : list));
    changed = true;
  }
  return changed ? { ...skeleton, screens: screens.map((screen, index) => ({ ...screen, calls: calls[index]! })) } : skeleton;
}
