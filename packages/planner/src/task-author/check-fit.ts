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
const PRESENT_TIME = /^(now|nowUtc|nowIso|nowMs|today)$/;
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

/** Why this check cannot pass against this signature; empty when it can, or when that is not certain. */
export function misfits(check: FitCheck, signature: Signature): string[] {
  if (check.kind !== "unit" || check.assertion === "module_contract") return [];
  const found: string[] = [];
  const throws = THROWS.test(check.expected.trim());
  const values = valuesOf(check.input);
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
  const returns = shapes(signature.returns);
  const expected = json(check.expected);
  if (!throws && returns?.every((shape) => shape.is === "never") === true) found.push("expects an answer but it never returns one");
  else if (!throws && expected !== null && !PART.test(check.assertion.trim()) && !fits(expected.value, returns)) {
    found.push(`expects ${check.expected} but it returns ${signature.returns}`);
  }
  return found;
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
 * A check that does not fit, changed without a model call: extra values are dropped, and "[]" for an answer that holds
 * one list looks at that list. Anything else becomes the plain module check. Null when the check already fits.
 */
export function fitCheck(check: FitCheck, signature: Signature): FittedCheck | null {
  const why = misfits(check, signature);
  if (why.length === 0) return null;
  const values = valuesOf(check.input);
  const wanted = signature.params.filter((param) => !DATABASE(param)).length;
  let fixed: FitCheck = values !== null && values.length > wanted ? { ...check, input: JSON.stringify(values.slice(0, wanted)) } : check;
  const answer = shapes(signature.returns);
  const lists = answer?.length === 1 && answer[0]!.is === "object" ? [...answer[0]!.members].filter(([, type]) => shapes(type)?.every((shape) => shape.is === "array") === true) : [];
  if (fixed.expected.trim() === "[]" && lists.length === 1) fixed = { ...fixed, assertion: `expect(result.${lists[0]![0]}).toEqual([])` };
  if (misfits(fixed, signature).length === 0) return { input: fixed.input, expected: fixed.expected, assertion: fixed.assertion };
  return {
    input: "",
    expected: "true",
    assertion: "module_contract",
    note: `The example ${callOf(check)} does not fit "${signature.text}" (the check ${why.join(" and ")}), so only the export is checked, not what it answers.`,
  };
}

/** The signature the detail gives for the function a check calls, if it can be read. */
export function signatureFor(check: FitCheck, exports: readonly { readonly name: string; readonly signature: string }[]): Signature | null {
  const given = exports.find((item) => item.name === check.exportName);
  return given === undefined ? null : parseSignature(given.signature);
}

/** One sentence for each of a task's checks that cannot pass against its own signatures. */
export function checkMisfits(checks: readonly FitCheck[], exports: readonly { readonly name: string; readonly signature: string }[]): string[] {
  return checks.flatMap((check) => {
    const signature = signatureFor(check, exports);
    const why = signature === null ? [] : misfits(check, signature);
    return why.length === 0 ? [] : [misfitSentence(check, signature!, why)];
  });
}
