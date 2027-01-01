/**
 * A discount never raises what is owed. A money function is called again with a bigger and bigger discount; a total
 * that rises each time is wrong whatever the plan says. Nothing here needs to know the right amount.
 *
 * The total has to rise twice (no discount, some, much) before anything is said: a limit a discount can take an order
 * under (free delivery from a sum on) raises the total once, and that is a working app.
 */

/**
 * Only shares. An amount off is kept below zero by some apps, and a plain `discount` may be either: feeding those a
 * number above zero would call a working app broken.
 */
const OPTION = /^discount_?(?:pct|percent|percentage|rate)$/i;
const OWED = /total|due|payable/i;
/** Totals of something else than the money owed, which may well grow with a discount. */
const NOT_OWED = /discount|sav(?:ed|ing)|off$|^off|reduc|rebate|before|original|gross|sub|tax|vat|qty|quantity|count|items|points/i;

/** One call of the money function per step, from no discount upwards. */
export interface DiscountProbe {
  readonly option: string;
  readonly args: readonly (readonly unknown[])[];
}

/** The discount options a source file names: `discountPct`, `discount_percent`, `discountRate`. */
export function discountOptions(source: string): string[] {
  const names = source.match(/\bdiscount\w*/gi) ?? [];
  return [...new Set(names.filter((name) => OPTION.test(name)))];
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** The example call again with each discount the source names, set on its last argument when that is an object. */
export function discountProbes(source: string, args: readonly unknown[]): DiscountProbe[] {
  const last = args.at(-1);
  if (!isPlainObject(last)) return [];
  return discountOptions(source).map((option) => {
    const steps = /rate$/i.test(option) ? [0, 0.1, 0.5] : [0, 10, 50];
    return { option, args: steps.map((value) => [...args.slice(0, -1), { ...last, [option]: value }]) };
  });
}

/** Every amount in an answer that is a total owed, by where it stands. */
function owed(value: unknown, path: string, depth: number, found: Map<string, number>): Map<string, number> {
  if (typeof value === "number") {
    const name = path.split(".").at(-1) ?? "";
    if (Number.isFinite(value) && OWED.test(name) && !NOT_OWED.test(name)) found.set(path, value);
  } else if (isPlainObject(value) && depth < 3) {
    for (const [key, item] of Object.entries(value)) owed(item, path === "" ? key : `${path}.${key}`, depth + 1, found);
  }
  return found;
}

/**
 * The total that rose with every bigger discount, or null. `answers` are what the function gave for the probe's calls,
 * in order; `functionName` names an answer that is just a number.
 */
export function totalRaisedByDiscount(answers: readonly unknown[], functionName: string): { readonly name: string; readonly values: readonly number[] } | null {
  if (answers.length < 3) return null;
  const totals = answers.map((answer) => (typeof answer === "number" ? owed({ [functionName]: answer }, "", 0, new Map()) : owed(answer, "", 0, new Map())));
  for (const name of totals[0]!.keys()) {
    const values = totals.map((found) => found.get(name));
    if (values.every((value, index) => value !== undefined && (index === 0 || value > values[index - 1]!))) return { name, values: values as number[] };
  }
  return null;
}
