/** b) One status set, shape, limit and consumer list per route; c) example inputs that fit; e) a sign-in rule per route. */
import { byCode, contractFor, needs, partOfTask, quote, routeOf, taskText } from "./shared.js";
import type { ConsistencyPlan, Finding, PlanContract, PlanTask } from "./types.js";

const API = /^(GET|POST|PUT|PATCH|DELETE)\s+(\/\S*)/i;
const NO_CUT = /\b(?:with no cut|no cut|no limit|without (?:a )?limit|never cut|all of them, however many)\b/i;
const AT_MOST = /\b(?:at most|up to|no more than|limit(?:ed)? (?:of|to)) (\d[\d,]*) (rows?|items?|entries|records|results|orders|tasks|products|notes)\b/i;

function consumers(plan: ConsistencyPlan): Finding[] {
  const wrongLists: string[] = [];
  for (const contract of plan.contracts) {
    const callers = new Set(plan.screens.filter((screen) => screen.calls.includes(contract.id) && screen.owner !== "").map((screen) => screen.owner));
    if (callers.size === 0) continue;
    const listed = new Set(contract.consumers);
    const missing = [...callers].filter((id) => id !== contract.producer && !listed.has(id));
    const extra = [...listed].filter(
      (id) => !callers.has(id) && !plan.tasks.some((task) => task.featureId === id && (task.contractIds.includes(contract.id) || taskText(task).includes(contract.route))),
    );
    if (missing.length === 0 && extra.length === 0) continue;
    wrongLists.push(`${routeOf(contract)} (listed: ${[...listed].join(", ") || "nobody"}; called by: ${[...callers].join(", ")})`);
  }
  if (wrongLists.length === 0) return [];
  return [
    {
      check: "b",
      trust: "block",
      place: "the users of the server addresses",
      sides: ["The design lists who uses each address", `the pages that call them are others: ${wrongLists.slice(0, 4).join("; ")}${wrongLists.length > 4 ? ` and ${String(wrongLists.length - 4)} more` : ""}`],
      change: "The users of each address have to be the features whose pages and tasks call it.",
      plain: "The design names the wrong parts of the app as the users of some server addresses.",
      part: { kind: "design" },
    },
  ];
}

function statuses(plan: ConsistencyPlan): Finding[] {
  const found: Finding[] = [];
  for (const task of plan.tasks) {
    for (const check of task.checks) {
      const at = API.exec(check.entryPoint);
      const status = /^\s*"?([1-5]\d\d)\b/.exec(check.expected)?.[1];
      if (at === null || status === undefined) continue;
      const contract = contractFor(plan, at[1]!, at[2]!);
      if (contract === undefined || contract.statuses.length === 0 || contract.statuses.some((one) => one.code === Number(status))) continue;
      found.push({
        check: "b",
        trust: Number(status) < 300 ? "block" : "warn",
        place: `${task.id}, check ${check.id}`,
        sides: [`The check expects ${status}`, `${routeOf(contract)} answers ${contract.statuses.map((one) => String(one.code)).join(", ")}`],
        change: "Use a status the address has, or add the status to the address.",
        plain: "A test expects an answer that the planned server never gives.",
        part: partOfTask(task),
      });
    }
  }
  return found;
}

/** The task that serves a route and the tasks it builds on. */
function behind(plan: ConsistencyPlan, contract: PlanContract): PlanTask[] {
  const byId = new Map(plan.tasks.map((task) => [task.id, task] as const));
  const serving = plan.tasks.filter((task) => !byCode(task) && task.contractIds.includes(contract.id) && task.featureId === contract.producer && task.writeScope.every((file) => !file.endsWith(".tsx")));
  return plan.tasks.filter((task) => serving.includes(task) || serving.some((one) => needs(byId, one.id, task.id) && task.featureId === contract.producer));
}

function limits(plan: ConsistencyPlan): Finding[] {
  const found: Finding[] = [];
  for (const contract of plan.contracts) {
    const said = [contract.text, contract.requestType, contract.responseType, ...contract.statuses.map((one) => one.when)].join(" ");
    if (!NO_CUT.test(said)) continue;
    for (const task of behind(plan, contract)) {
      const limit = AT_MOST.exec(taskText(task));
      if (limit === null) continue;
      found.push({
        check: "b",
        // Two sentences: they may speak of two different lists.
        trust: "warn",
        place: `${routeOf(contract)} and ${task.id}`,
        sides: [`The address says ${quote(said.match(NO_CUT)![0])}`, `the task says ${quote(limit[0])}`],
        change: "State one limit in both, or none.",
        plain: `One part of the plan says a list is never cut short, another says "${limit[0]}".`,
        part: partOfTask(task),
      });
      break;
    }
  }
  return found;
}

interface Field {
  readonly name: string;
  readonly optional: boolean;
  readonly type: string;
  readonly note: string;
}

/** The fields of `{ a: string; b?: number }`, one level deep. Null when the text is not such an object. */
export function fieldsOf(type: string): Field[] | null {
  const text = type.trim();
  if (!text.startsWith("{") || !text.endsWith("}")) return null;
  const parts: string[] = [""];
  let depth = 0;
  for (let index = 1; index < text.length - 1; index += 1) {
    const letter = text[index]!;
    if (letter === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      const stop = end < 0 ? text.length - 1 : end + 2;
      parts[parts.length - 1] += text.slice(index, stop);
      index = stop - 1;
      continue;
    }
    if ("{[(<".includes(letter)) depth += 1;
    else if ("}])>".includes(letter)) depth -= 1;
    if (depth === 0 && (letter === ";" || letter === ",")) parts.push("");
    else parts[parts.length - 1] += letter;
  }
  return parts.flatMap((part) => {
    const note = [...part.matchAll(/\/\*([\s\S]*?)\*\//g)].map((match) => match[1]!.trim()).join(" ");
    const match = /^\s*(\w+)(\?)?\s*:\s*([\s\S]+?)\s*$/.exec(part.replace(/\/\*[\s\S]*?\*\//g, " "));
    return match === null ? [] : [{ name: match[1]!, optional: match[2] !== undefined, type: match[3]!.trim(), note }];
  });
}

/** What is wrong with a value for a field, or null. */
function misfit(field: Field, value: unknown): string | null {
  const literals = [...field.type.matchAll(/'([^']*)'/g)].map((match) => match[1]!);
  if (literals.length > 0 && !/[{\[]/.test(field.type)) return literals.includes(value as string) ? null : `${field.name} is not one of ${literals.join(", ")}`;
  const many = field.type.endsWith("[]");
  if (many && !Array.isArray(value)) return `${field.name} is not a list`;
  const kind = many || field.type.startsWith("{") ? "" : /^(string|number|boolean)\b/.exec(field.type)?.[1];
  if (kind && typeof value !== kind && !(value === null && field.type.includes("null"))) return `${field.name} is not a ${kind}`;
  if (typeof value === "string") {
    const range = /(\d+)\s*(?:-|to)\s*(\d+) char/.exec(field.note);
    const max = /\bmax (?:of )?(\d+)/.exec(field.note)?.[1] ?? range?.[2];
    const length = field.note.includes("trimmed") ? value.trim().length : value.length;
    if (range && length < Number(range[1])) return `${field.name} is shorter than ${range[1]!} characters`;
    if (max !== undefined && length > Number(max)) return `${field.name} is longer than ${max} characters`;
  }
  if (typeof value === "number") {
    const least = />=\s*(-?\d+)/.exec(field.note)?.[1];
    if (least !== undefined && value < Number(least)) return `${field.name} is below ${least}`;
    if (/\binteger\b|\bwhole\b/.test(field.note) && !Number.isInteger(value)) return `${field.name} is not a whole number`;
  }
  return null;
}

const objectOf = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/**
 * The body an example sends: a JSON object, alone or after the route, or inside `{method, path, body}`. `{}` for no input
 * at all, and null for an input written in words, which says too little to be judged.
 */
function bodyOf(input: string): Record<string, unknown> | null {
  const text = input.trim();
  if (text === "") return {};
  const start = text.indexOf("{");
  if (start < 0 || !/^(?:(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S*\s*)?\{/.test(text)) return null;
  try {
    const value = objectOf(JSON.parse(text.slice(start)) as unknown);
    if (value !== null && "body" in value && ("method" in value || "path" in value)) return objectOf(value.body) ?? {};
    return value;
  } catch {
    return null;
  }
}

function examples(plan: ConsistencyPlan): Finding[] {
  const found: Finding[] = [];
  const judge = (method: string, path: string, given: Record<string, unknown> | null, place: string, part: Finding["part"]): void => {
    const contract = contractFor(plan, method, path);
    if (contract === undefined || given === null || method.toUpperCase() === "GET") return;
    // What the address carries in its path is not sent again.
    const inPath = new Set([...contract.route.matchAll(/[:{](\w+)\}?/g)].map((match) => match[1]!));
    const fields = fieldsOf(contract.requestType)?.filter((field) => !inPath.has(field.name));
    if (fields === undefined) return;
    const wrong = [
      ...fields.filter((field) => !field.optional && given[field.name] === undefined).map((field) => `it has no ${field.name}`),
      ...fields.flatMap((field) => (given[field.name] === undefined ? [] : (misfit(field, given[field.name]) ?? []))),
      ...Object.keys(given).filter((name) => !inPath.has(name) && !fields.some((field) => field.name === name)).map((name) => `${name} is not a field of it`),
    ];
    if (wrong.length === 0) return;
    found.push({
      check: "c",
      trust: "block",
      place,
      sides: [`The example is sent to ${routeOf(contract)} and expected to succeed`, `by the address's own shape ${wrong.join(", ")}`],
      change: "Send what the address asks for, or change what it asks for.",
      plain: "A test sends incomplete or wrong data and expects it to work, so a correct app would fail it.",
      part,
    });
  };
  for (const task of plan.tasks) {
    for (const check of task.checks) {
      const at = API.exec(check.entryPoint);
      if (at !== null && /^\s*"?2\d\d\b/.test(check.expected)) judge(at[1]!, at[2]!, bodyOf(check.input), `${task.id}, check ${check.id}`, partOfTask(task));
    }
  }
  for (const feature of plan.features) {
    feature.journey.forEach((step, index) => {
      const next = feature.journey[index + 1];
      if (step.do !== "request" || next?.do !== "expectStatus" || next.status >= 300) return;
      judge(step.method, step.path, bodyOf(step.body ?? ""), `journey of ${feature.id}, step ${String(index + 1)}`, { kind: "feature", featureId: feature.id, taskId: "" });
    });
  }
  return found;
}

const NEEDS_SIGN_IN = /\b(?:session required|requires? (?:a |an )?(?:owner |user |valid )?(?:session|sign[- ]?in)|signed[- ]in only)\b/i;
const OPEN_TO_ALL = /\b(?:no sign[- ]?in|without (?:signing in|a session|sign[- ]?in)|anyone|public|no account)\b/i;

function signIn(plan: ConsistencyPlan): Finding[] {
  const found: Finding[] = [];
  for (const contract of plan.contracts) {
    const callers = plan.screens.filter((screen) => screen.calls.includes(contract.id));
    if (callers.length === 0) continue;
    const said = [contract.text, ...contract.statuses.map((one) => one.when)].join(" ");
    const guarded = contract.statuses.some((one) => one.code === 401) || NEEDS_SIGN_IN.test(said);
    // A wrong password is answered 401 too: the way in is not itself behind a sign-in.
    const wayIn = /(?:sign|log)-?(?:in|out|up)|session|password|setup|register/i.test(contract.route);
    const signedOnly = callers.every((screen) => screen.signedIn);
    // A design that marks no page as signed in has not said which are open.
    const publicOnly = plan.screens.some((screen) => screen.signedIn) && callers.every((screen) => !screen.signedIn);
    if (!guarded && !wayIn && signedOnly && contract.method.toUpperCase() !== "GET" && !OPEN_TO_ALL.test(said)) {
      found.push({
        check: "e",
        trust: "block",
        place: routeOf(contract),
        sides: ["Only pages behind the sign-in call this address, and it changes data", "it has no rule that asks for a sign-in"],
        change: "Say that it needs a session and answer 401 without one.",
        plain: "Something only the signed-in person should do is not planned to ask for a sign-in.",
        part: { kind: "design" },
      });
    } else if (contract.statuses.some((one) => one.code === 401) && !wayIn && publicOnly) {
      found.push({
        check: "e",
        trust: "block",
        place: routeOf(contract),
        sides: ["Only pages open to everyone call this address", "it asks for a sign-in"],
        change: "Open the address, or put the page behind the sign-in.",
        plain: "A page that is open to everyone needs something that asks for a sign-in.",
        part: { kind: "design" },
      });
    }
  }
  const unsaid = plan.documents.flatMap((doc) => doc.text.split("\n").filter((line) => /^\|\s*(?:GET|POST|PUT|PATCH|DELETE)\s*\|.*\|\s*not recorded\s*\|$/.test(line)));
  if (unsaid.length > 0) {
    found.push({
      check: "e",
      trust: "block",
      place: "the table of server addresses",
      sides: ["The security part says which actions need a sign-in", `the table says "not recorded" for ${String(unsaid.length)} addresses`],
      change: "EF's table has to state each address's rule.",
      plain: "The design does not list which server actions need a sign-in.",
      part: { kind: "ef" },
    });
  }
  return found;
}

export function checkRoutes(plan: ConsistencyPlan): Finding[] {
  return [...consumers(plan), ...statuses(plan), ...limits(plan), ...examples(plan), ...signIn(plan)];
}
