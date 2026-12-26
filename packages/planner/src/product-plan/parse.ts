/** Reads the model's object. Tolerant: missing parts are empty, extra keys are ignored. The checks are in validate.ts. */
import type { CapabilityPriority, ProductPlan } from "./types.js";

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : typeof value === "number" ? String(value) : "";
const records = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const texts = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).map(text).filter((item) => item !== "");
const truth = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : value === "false" || value === "no" ? false : value === "true" || value === "yes" ? true : fallback;
const oneOf = <T extends string>(value: unknown, options: readonly T[], fallback: T): T => {
  const said = text(value).toLowerCase();
  return options.find((option) => option === said) ?? fallback;
};

/** Null when the value is not an object at all. A source that was not fetched is general knowledge. */
export function parseProductPlan(raw: unknown, fetchedSources: ReadonlySet<string> = new Set()): ProductPlan | null {
  if (!isRecord(raw)) return null;
  return {
    problem: text(raw["problem"]),
    success: text(raw["success"]),
    ...(records(raw["access"]).length > 0 ? { access: records(raw["access"]).map((item) => ({ actor: text(item["actor"]), open_by: text(item["open_by"]) })) } : {}),
    ...(Array.isArray(raw["managed_by"]) ? { managed_by: texts(raw["managed_by"]) } : {}),
    ...(text(raw["nobody_manages"]) === "" ? {} : { nobody_manages: text(raw["nobody_manages"]) }),
    ...(records(raw["removed"]).length > 0 ? { removed: records(raw["removed"]).map((item) => ({ id: text(item["id"]), by: text(item["by"]) })) } : {}),
    ...(["local_machine", "managed_host", "own_servers"].includes(text(raw["runs_on"])) ? { runs_on: text(raw["runs_on"]) as "local_machine" } : {}),
    ...(typeof raw["own_devices"] === "boolean" ? { own_devices: raw["own_devices"] } : {}),
    nothing_left_out: text(raw["nothing_left_out"]),
    actors: records(raw["actors"]).map((item) => ({
      name: text(item["name"]),
      wants: text(item["wants"]),
      signs_in: truth(item["signs_in"], true),
    })),
    patterns: records(raw["patterns"]).map((item) => ({
      pattern: text(item["pattern"]),
      mistake: text(item["mistake"]),
      use: oneOf(item["use"], ["now", "later", "no"] as const, "now"),
      reason: text(item["reason"]),
      source: fetchedSources.has(text(item["source"])) ? text(item["source"]) : "general_knowledge",
    })),
    capabilities: records(raw["capabilities"]).map((item) => ({
      id: text(item["id"]),
      title: text(item["title"]),
      actor: text(item["actor"]),
      story: text(item["story"]),
      // An unknown word is kept as it is, so the check can name it.
      priority: text(item["priority"]).toLowerCase() as CapabilityPriority,
      reason: text(item["reason"]),
      basis: texts(item["basis"]),
      ...(fetchedSources.has(text(item["source"])) ? { source: text(item["source"]) } : {}),
      acceptance: records(item["acceptance"]).map((one) => ({ given: text(one["given"]), when: text(one["when"]), then: text(one["then"]) })),
      failure_cases: records(item["failure_cases"]).map((one) => ({ goes_wrong: text(one["goes_wrong"]), sees: text(one["sees"]) })),
    })),
    permissions: records(raw["permissions"]).map((item) => ({
      actor: text(item["actor"]),
      capability: texts(item["capability"] ?? item["capabilities"]),
      action: text(item["action"]),
      object: text(item["object"]),
      // Only a clear yes allows: "False", "denied" or a missing value must not open anything.
      allowed: item["allowed"] === true || /^(?:true|yes)$/i.test(text(item["allowed"])),
      ...(["own", "shared_view", "shared_change", "others"].includes(text(item["reaches"])) ? { reaches: text(item["reaches"]) as "own" } : {}),
      basis: texts(item["basis"]),
    })),
    lifecycles: records(raw["lifecycles"]).map((item) => ({
      thing: text(item["thing"]),
      states: texts(item["states"]),
      moves: records(item["moves"]).map((one) => ({ from: text(one["from"]), to: text(one["to"]), actor: text(one["actor"]) })),
      basis: texts(item["basis"]),
    })),
    rules: records(raw["rules"]).map((item) => ({ id: text(item["id"]), text: text(item["text"]), basis: texts(item["basis"]), ...(text(item["holds_by"]) === "leaving_out" ? { holds_by: "leaving_out" as const } : {}) })),
    assumptions: records(raw["assumptions"]).map((item) => ({
      text: text(item["text"] ?? item["assumption"]),
      why: text(item["why"]),
      if_wrong: text(item["if_wrong"]),
      ...(text(item["offers"]) === "" ? {} : { offers: text(item["offers"]) }),
    })),
    settled_conflicts: records(raw["settled_conflicts"]).map((item) => ({
      inputs: texts(item["inputs"] ?? item["basis"]),
      winner: text(item["winner"]),
      reason: text(item["reason"] ?? item["text"]),
    })),
  };
}

/** Enough to build from: at least one person and one capability of the first version. */
export function isUsableProductPlan(plan: ProductPlan | null): plan is ProductPlan {
  return (
    plan !== null &&
    plan.actors.some((actor) => actor.name !== "") &&
    plan.capabilities.some((item) => (item.priority === "must" || item.priority === "should") && item.id !== "" && item.title !== "" && item.story !== "")
  );
}

export const inVersionOne = (priority: CapabilityPriority): boolean => priority === "must" || priority === "should";
