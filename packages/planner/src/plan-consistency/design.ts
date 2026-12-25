/** The parts of an accepted design that can be checked before there is one task. */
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
    entities: list(design.entities).map((entity) => ({ table: text(entity.table), columns: list(entity.fields).map((field) => text(field.name)) })),
    risks: [],
    flows: [],
    stack: [],
    sharedRules: [],
    decisions: [],
    operations: "",
    documents: [],
  };
}
