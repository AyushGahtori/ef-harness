/** The parts of an accepted design that can be checked before there is one task, and the user lists code can set right. */
import type { ConsistencyPlan } from "./types.js";

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

export function consistencyPlanOfDesign(draft: unknown): ConsistencyPlan {
  const design = record(draft);
  return {
    features: [],
    tasks: [],
    contracts: list(design.contracts).map((contract) => ({
      id: text(contract.id),
      producer: text(contract.producer),
      consumers: texts(contract.consumers),
      method: text(contract.method),
      route: text(contract.route),
      text: text(contract.schema),
      requestType: text(contract.request_type),
      responseType: text(contract.response_type),
      statuses: list(contract.statuses).map((status) => ({ code: Number(status.code), when: text(status.when) })),
    })),
    screens: list(design.screens).map((screen) => ({ route: text(screen.route), owner: text(screen.owner), signedIn: screen.signed_in === true, calls: texts(screen.calls) })),
    entities: [],
    risks: [],
    flows: [],
    stack: [],
    sharedRules: [],
    decisions: [],
    operations: "",
    documents: [],
  };
}

/**
 * The design with each address's users as its pages say: the features whose pages call it are added, and one that no
 * page of its own calls is taken out when others do. No model is needed for that. Null when nothing was wrong.
 */
export function withCalledConsumers(draft: unknown): Json | null {
  const design = record(draft);
  const screens = consistencyPlanOfDesign(design).screens;
  let changed = false;
  const contracts = list(design.contracts).map((contract) => {
    const callers = [...new Set(screens.filter((screen) => screen.calls.includes(text(contract.id)) && screen.owner !== "").map((screen) => screen.owner))];
    if (callers.length === 0) return contract;
    const listed = texts(contract.consumers);
    if (callers.every((id) => id === contract.producer || listed.includes(id)) && listed.every((id) => callers.includes(id))) return contract;
    changed = true;
    return { ...contract, consumers: callers };
  });
  return changed ? { ...design, contracts } : null;
}
