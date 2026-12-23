/**
 * The feature planner is sent each fact once. Its input carries every contract in input.contracts, again in the
 * architecture view and again as owned endpoints; and a grouped requirement's check sketch is its own sentences again.
 * Only the text sent to the model is cut: the checks and the stand-in plan still read the whole input.
 */

type Json = Record<string, unknown>;

export function plannerPromptInput(input: unknown): unknown {
  if (!isRecord(input)) return input;
  const context = isRecord(input["architectureContext"]) ? input["architectureContext"] : null;
  const contracts = records(input["contracts"]);
  const owned = new Map(records(context?.["ownedEndpoints"]).map((endpoint) => [endpoint["contractId"], endpoint]));
  const listed = new Set(contracts.map((contract) => contract["id"]));
  const out: Json = { ...input };

  if (context && records(context["contracts"]).every((contract) => listed.has(contract["id"]))) {
    const { contracts: _repeated, ...rest } = context;
    out["architectureContext"] = rest;
  }
  if (contracts.length > 0) {
    out["contracts"] = contracts.map((contract) => {
      const endpoint = owned.get(contract["id"]);
      return endpoint ? without(contract, ["responseType", "statuses"].filter((key) => same(contract[key], endpoint[key]))) : contract;
    });
  }
  if (Array.isArray(input["requirements"])) {
    out["requirements"] = records(input["requirements"]).map((requirement) =>
      /^Verify the \d+ grouped behaviors:/.test(String(requirement["oracleSketch"] ?? ""))
        ? without(requirement, ["oracleSketch"])
        : requirement,
    );
  }
  return out;
}

function without(value: Json, keys: readonly string[]): Json {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
