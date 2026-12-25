/**
 * The feature planner writes unit checks before the task author gives the signatures. This compares each check with the
 * signature of the function it calls, the way the runner calls it: a database and a missing present time are passed by
 * the runner. What cannot be read is no finding.
 */

export interface FitCheck {
  readonly id: string;
  readonly kind: string;
  readonly exportName?: string;
  readonly input: string;
  readonly expected: string;
  readonly assertion: string;
}

export interface Signature {
  readonly text: string;
  readonly params: readonly { readonly name: string; readonly type: string; readonly optional: boolean; readonly rest: boolean }[];
  /** Empty when the signature gives none. */
  readonly returns: string;
}

/** Splits at `separator` where no bracket or quote is open. The `>` of `=>` closes nothing. */
function split(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote !== "") quote = char === quote ? "" : quote;
    else if (char === "'" || char === '"' || char === "`") quote = char;
    else if ("([{<".includes(char)) depth += 1;
    else if (")]}".includes(char) || (char === ">" && text[index - 1] !== "=")) depth -= 1;
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** Where the bracket opened at `open` closes, or -1. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if ("([{".includes(text[index]!)) depth += 1;
    else if (")]}".includes(text[index]!)) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

export function parseSignature(signature: string): Signature | null {
  const text = signature.trim().replace(/;$/, "");
  const head = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\s+)?[\w$]*\s*(?:<[^()]*>)?\s*\(/.exec(text);
  if (head === null) return null;
  const open = head[0].length - 1;
  const end = closing(text, open);
  if (end < 0) return null;
  const params = split(text.slice(open + 1, end), ",").map((part) => {
    const [before = "", ...rest] = split(part, ":");
    const rest_ = before.startsWith("...");
    const name = before.replace(/^\.\.\./, "").replace(/\?$/, "").split("=")[0]!.trim();
    const type = rest.join(":");
    const [plain = "", fallback] = type.split(/\s=\s/);
    return { name, type: plain.trim(), optional: before.endsWith("?") || before.includes("=") || fallback !== undefined, rest: rest_ };
  });
  return { text, params, returns: text.slice(end + 1).replace(/^\s*(?::|=>)/, "").trim() };
}

type Shape =
  | { readonly is: "string" | "number" | "boolean" | "null" | "undefined" | "never" }
  | { readonly is: "literal"; readonly value: string | number | boolean }
  | { readonly is: "array"; readonly of: readonly Shape[] | null }
  | { readonly is: "object"; readonly members: ReadonlyMap<string, string> };

/** What a type allows, or null when it is not certain (a named type, `unknown`): then anything fits. */
function shapes(type: string): Shape[] | null {
  const out: Shape[] = [];
  for (let member of split(type, "|")) {
    member = member.replace(/^readonly\s+/, "");
    const promise = /^Promise<([\s\S]*)>$/.exec(member) ?? (member.startsWith("(") && closing(member, 0) === member.length - 1 ? [member, member.slice(1, -1)] : null);
    if (promise) {
      const inner = shapes(promise[1]!);
      if (inner === null) return null;
      out.push(...inner);
      continue;
    }
    const list = /^(?:Readonly)?Array<([\s\S]*)>$/.exec(member) ?? /^([\s\S]+)\[\]$/.exec(member);
    if (list) out.push({ is: "array", of: shapes(list[1]!) });
    else if (/^\[[\s\S]*\]$/.test(member)) out.push({ is: "array", of: null });
    else if (/^(string|number|boolean|null|undefined|never)$/.test(member)) out.push({ is: member as "string" });
    else if (member === "void") out.push({ is: "undefined" });
    else if (/^(['"])[^'"]*\1$/.test(member)) out.push({ is: "literal", value: member.slice(1, -1) });
    else if (/^(true|false|-?\d+(\.\d+)?)$/.test(member)) out.push({ is: "literal", value: JSON.parse(member) as number });
    else if (/^Record<[\s\S]*>$/.test(member)) out.push({ is: "object", members: new Map() });
    else if (member.startsWith("{") && closing(member, 0) === member.length - 1) {
      const fields = split(member.slice(1, -1).replace(/;/g, ","), ",").map((field) => {
        const [name = "", ...rest] = split(field, ":");
        return [name.replace(/\?$/, ""), rest.join(":")] as const;
      });
      out.push({ is: "object", members: new Map(fields) });
    } else return null;
  }
  return out.length > 0 ? out : null;
}

function fits(value: unknown, allowed: readonly Shape[] | null): boolean {
  if (allowed === null) return true;
  return allowed.some((shape) => {
    if (shape.is === "literal") return value === shape.value;
    if (shape.is === "null") return value === null;
    if (shape.is === "array") return Array.isArray(value) && value.every((item) => fits(item, shape.of));
    if (shape.is === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
    return typeof value === shape.is;
  });
}

const json = (text: string): { value: unknown } | null => {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
};
const DATABASE = (param: Signature["params"][number]): boolean => /^(db|database)$/i.test(param.name) || /\bDatabaseSync\b/.test(param.type);
// As the runner reads it: it hands over the present time itself.
const PRESENT_TIME = /^(?:now|today)(?:Utc|Iso|Ms|Date|Text)?$/i;
/** A route handler: the runner builds the request and the context from whatever the check names. */
const HANDLER = (signature: Signature): boolean => /^(?:Next)?Request$/.test(signature.params[0]?.type ?? "");
/** What a check writes where the database goes. */
const STAND_IN = (value: unknown): boolean => value === null || typeof value === "object" || (typeof value === "string" && /^(?:db|database)$/i.test(value));
const THROWS = /^(?:throws|rejects)\b/i;
/** An assertion that looks at one part of the answer: the runner then judges that part. */
const PART = /^expect\(\s*(?:Object\.keys\(\s*)?(?:result|res|value|output)\s*[.[]/;

/** The values the runner passes, or null when the input is not written as JSON. */
function valuesOf(input: string): unknown[] | null {
  if (input.trim() === "") return [];
  const parsed = json(input);
  return parsed === null ? null : Array.isArray(parsed.value) ? parsed.value : [parsed.value];
}

export function callOf(check: FitCheck): string {
  const values = valuesOf(check.input);
  const args = values === null ? check.input : values.map((value) => JSON.stringify(value)).join(", ");
  return `${check.exportName ?? ""}(${args}) ${THROWS.test(check.expected) ? check.expected : `returns ${check.expected}`}`;
}

/** The values left when a written stand-in for the database is taken out. */
function withoutStandIn(values: unknown[], signature: Signature): unknown[] {
  const database = signature.params.findIndex(DATABASE);
  if (database >= 0) return values.length >= signature.params.length && STAND_IN(values[database]) ? values.filter((_, index) => index !== database) : values;
  // A function that opens the database itself takes none, though the check may still write one.
  return values.length === signature.params.length + 1 && STAND_IN(values[0]) ? values.slice(1) : values;
}

/** Why the values do not suit the parameters. The function may still answer as expected, so this never gives a check up. */
function doubts(check: FitCheck, signature: Signature): string[] {
  if (HANDLER(signature)) return [];
  const found: string[] = [];
  const throws = THROWS.test(check.expected.trim());
  const written = valuesOf(check.input);
  const values = written === null ? null : withoutStandIn(written, signature);
  const params = signature.params.filter((param) => !DATABASE(param));
  // A refusal of no input at all is what such a check is about.
  if (values !== null && !(throws && values.length === 0)) {
    if (values.length > params.length && !params.some((param) => param.rest)) found.push(`passes ${String(values.length)} values but it takes ${String(params.length)}`);
    params.forEach((param, index) => {
      if (param.rest) return;
      if (index >= values.length) {
        const types = shapes(param.type);
        if (!param.optional && !PRESENT_TIME.test(param.name) && types?.some((shape) => shape.is === "undefined") !== true) found.push(`gives no value for ${param.name}`);
      } else if (!throws && !(values[index] === null && param.optional) && !fits(values[index], shapes(param.type))) {
        found.push(`passes ${JSON.stringify(values[index])} for ${param.name}, which is ${param.type}`);
      }
    });
  }
  return found;
}

/** Why this check can never pass: no answer of the signature's type equals the expected one. Any doubt: empty. */
function impossible(check: FitCheck, signature: Signature): string[] {
  if (THROWS.test(check.expected.trim())) return [];
  const returns = shapes(signature.returns);
  if (returns?.every((shape) => shape.is === "never") === true) return ["expects an answer but it never returns one"];
  const expected = json(check.expected);
  if (expected === null || PART.test(check.assertion.trim()) || check.expected.includes('"$type"') || fits(expected.value, returns)) return [];
  // The runner also compares a number with the status of an answer that has one.
  if (typeof expected.value === "number" && returns?.some((shape) => shape.is === "object" && shape.members.has("status")) === true) return [];
  return [`expects ${check.expected} but it returns ${signature.returns}`];
}

/** What the task author is told about a check and a signature; empty when they suit each other or that is not certain. */
export function misfits(check: FitCheck, signature: Signature): string[] {
  if (check.kind !== "unit" || check.assertion === "module_contract") return [];
  return [...doubts(check, signature), ...impossible(check, signature)];
}

/** The one sentence the task author is told. */
export function misfitSentence(check: FitCheck, signature: Signature, why: readonly string[]): string {
  return `Check ${check.id} cannot pass: it calls ${callOf(check)}, and your signature "${signature.text}" does not fit, because the check ${why.join(" and ")}. Change the export's signature and the steps so that this call fits.`;
}

export interface FittedCheck {
  readonly input: string;
  readonly expected: string;
  readonly assertion: string;
  /** Set when the example was given up for the plain check that the module loads and exports the name. */
  readonly note?: string;
}

/**
 * A check changed without a model call. Values the function does not take are dropped, and "[]" for an answer that holds
 * one list looks at that list. Only a check that can still never pass becomes the plain module check. Null: leave it.
 */
export function fitCheck(check: FitCheck, signature: Signature): FittedCheck | null {
  if (check.kind !== "unit" || check.assertion === "module_contract") return null;
  const written = valuesOf(check.input);
  let fixed: FitCheck = check;
  if (written !== null && !HANDLER(signature)) {
    const values = withoutStandIn(written, signature);
    const wanted = signature.params.filter((param) => !DATABASE(param)).length;
    const extra = values.length > wanted && !signature.params.some((param) => param.rest);
    // The runner leaves out the stand-in of a database parameter by itself, so that input stays as it is written.
    const changes = extra || (values.length < written.length && !signature.params.some(DATABASE));
    if (changes) fixed = { ...check, input: JSON.stringify(extra ? values.slice(0, wanted) : values) };
  }
  const answer = shapes(signature.returns);
  const lists = answer?.length === 1 && answer[0]!.is === "object" ? [...answer[0]!.members].filter(([, type]) => shapes(type)?.every((shape) => shape.is === "array") === true) : [];
  if (fixed.expected.trim() === "[]" && lists.length === 1 && impossible(fixed, signature).length > 0) fixed = { ...fixed, assertion: `expect(result.${lists[0]![0]}).toEqual([])` };
  const never = impossible(fixed, signature);
  if (never.length === 0) return fixed === check ? null : { input: fixed.input, expected: fixed.expected, assertion: fixed.assertion };
  return {
    input: "",
    expected: "true",
    assertion: "module_contract",
    note: `The example ${callOf(check)} does not fit "${signature.text}" (the check ${never.join(" and ")}), so only the export is checked, not what it answers.`,
  };
}

/** The signature the detail gives for the function a check calls, if it can be read and there is only one. */
export function signatureFor(check: FitCheck, exports: readonly { readonly name: string; readonly signature: string }[]): Signature | null {
  const given = [...new Set(exports.filter((item) => item.name === check.exportName).map((item) => item.signature))];
  return given.length === 1 ? parseSignature(given[0]!) : null;
}

/** One sentence for each of a task's checks that cannot pass against its own signatures. */
export function checkMisfits(checks: readonly FitCheck[], exports: readonly { readonly name: string; readonly signature: string }[]): string[] {
  return checks.flatMap((check) => {
    const signature = signatureFor(check, exports);
    const why = signature === null ? [] : misfits(check, signature);
    return why.length === 0 ? [] : [misfitSentence(check, signature!, why)];
  });
}
