/**
 * A read that only signed-in pages call answers 401 without a sign-in, and its contract says so: the finished app is
 * asked exactly those addresses as a stranger (apps/daemon exposure-check).
 */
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
