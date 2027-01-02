/**
 * Who may call an address and which pages really do: told from the contract's own answers, the screens of the design
 * and what the tasks say. The architect's "consumers" are feature names and often name the wrong side.
 */
import { TASK_TEST_FILE } from "../../feature-plan/task-tests.js";
import type { GoldContract, GoldTask } from "./types.js";

export interface CallingScreen {
  readonly route: string;
  readonly calls: readonly string[];
  readonly owner: string;
}

const WRONG_SECRET = /PASSWORD|PASSCODE|CREDENTIAL|\bPIN\b|_PIN$/i;

/** The sign-in rule of a route, from the answers the contract itself lists. */
export function signInRule(contract: Pick<GoldContract, "statuses">): string {
  const statuses = contract.statuses ?? [];
  const refused = statuses.filter((status) => status.code === 401 || status.code === 403);
  if (refused.some((status) => status.code === 401 && !WRONG_SECRET.test(status.errorCode ?? ""))) return "signed in";
  const limits = refused.filter((status) => status.code === 403 && status.when.trim() !== "").map((status) => status.when.trim().replace(/\.$/, ""));
  const secret = refused.some((status) => WRONG_SECRET.test(status.errorCode ?? ""));
  return [secret ? "anyone, it checks the password" : "anyone", ...limits.map((when) => `refused when ${when}`)].join("; ");
}

/** A browser file: the only kind of task whose words about an address mean that a page calls it. */
const PAGE_FILE = /\/ui\/|\.[jt]sx$/;

/**
 * Whether the task builds the address, or only calls it. A page lists the contracts it calls exactly as the task that
 * answers them does, so a page of the same feature is a caller as soon as another task there, without a page, lists it too.
 */
export function makesContract(task: GoldTask, contract: GoldContract, tasks: readonly GoldTask[]): boolean {
  if (contract.producer !== task.featureId) return false;
  const isPage = (one: GoldTask): boolean => one.writeScope.some((file) => PAGE_FILE.test(file) && !TASK_TEST_FILE.test(file));
  if (!isPage(task)) return true;
  return !tasks.some((other) => other.id !== task.id && other.featureId === task.featureId && other.contractIds?.includes(contract.id) === true && !isPage(other));
}

function namesCall(task: GoldTask, contract: GoldContract): boolean {
  if (!(task.writeScope.some((file) => PAGE_FILE.test(file)))) return false;
  const words = [task.goal, ...(task.detail?.scope_steps.map((step) => step.detail) ?? [])].join("\n");
  const route = contract.route.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  return new RegExp(`\\b${contract.method ?? ""}\\s+(?:to\\s+)?${route}(?![\\w/{-])`).test(words);
}

/**
 * Each HTTP contract with the pages that call it and the features those pages belong to. A plan without screens keeps
 * what the architect wrote: there is nothing better to tell it from.
 */
export function withRouteUse(contracts: readonly GoldContract[], screens: readonly CallingScreen[], tasks: readonly GoldTask[]): GoldContract[] {
  return contracts.map((contract) => {
    if (contract.route === "" || screens.length === 0) return contract;
    const calling = screens.filter((screen) => screen.calls.includes(contract.id));
    const pages = new Set(calling.map((screen) => screen.route));
    const features = new Set(calling.map((screen) => screen.owner).filter((owner) => owner !== ""));
    for (const task of tasks.filter((item) => namesCall(item, contract))) {
      const own = screens.filter((screen) => task.goal.split(/[\s,;'"()]+/).includes(screen.route));
      for (const screen of own.slice(0, 1)) pages.add(screen.route);
      if (task.featureId !== "") features.add(task.featureId);
    }
    return { ...contract, calledBy: [...pages].sort(), consumers: [...features].sort() };
  });
}
