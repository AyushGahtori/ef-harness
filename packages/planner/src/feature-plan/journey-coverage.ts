/**
 * Does the journey prove what the requirements promise? Read off the plan alone, with no model call.
 *
 * "It works, but wrongly" is only seen when the journey does a thing and then looks at the result: a tick that is
 * still there after a reload, a deleted row that is gone while the others stay, a search that leaves something out.
 */
import { MOST_STEPS, type JourneyStep } from "./journey-steps.js";
import type { ContractInput } from "./types.js";

export type Behaviour = "create" | "change" | "delete" | "tick" | "filter" | "search" | "sort" | "signIn" | "signOut" | "option" | "control";

export interface CoverageRequirement {
  readonly id: string;
  readonly title?: string;
  readonly text: string;
}

export interface JourneyGap {
  readonly behaviour: Behaviour;
  /** The command option, query value or control name it is about. */
  readonly subject?: string;
  readonly requirementId: string;
  /** What stays unproven, in plain words. */
  readonly phrase: string;
}

export interface CoverageOptions {
  /** The feature stores data, whatever its requirements say. */
  readonly keeps?: boolean;
}

/**
 * "Update", "change", "save" and "remove" are also what an app does by itself ("the count updates", "spaces are
 * removed"). They count only when a person does them, so that nothing the app never offered is named as unchecked.
 */
const byPerson = (verbs: string): RegExp =>
  new RegExp(
    `\\b(?:users?|people|person|owners?|admins?|members?|visitors?|you|i)\\s+(?:(?:can|may|could|should|must|wants? to|(?:is|are) able to)\\s+(?:[\\w-]+,?\\s+){0,4}?(?:${verbs})\\b|(?:${verbs})s\\b)|(?:^|[.:]\\s+)(?:${verbs})\\s+(?:a|an|their|an existing|existing)\\b`,
    "gi",
  );

const VERBS: readonly (readonly [Behaviour, RegExp])[] = [
  ["create", /\b(?:add(?:s|ing)?|create[sd]?|creating|submit(?:s|ted|ting)?|upload(?:s|ed|ing)?)\b/gi],
  ["create", byPerson("save")],
  ["change", /\b(?:edit(?:s|ed|ing)?|renam(?:e|es|ed|ing))\b/gi],
  ["change", byPerson("update|change|modify")],
  // "Deleted" alone says what has happened to a record, not that the app offers to delete one.
  ["delete", /\b(?:delet(?:e|es|ing)|(?:can|may) be deleted|discard(?:s|ed|ing)?|clear completed)\b/gi],
  ["delete", byPerson("remove")],
  [
    "tick",
    /\b(?:(?:un)?tick(?:s|ed|ing)?|check(?:s|ed|ing)? off|toggl(?:e|es|ed|ing) (?:[\w-]+ ){0,3}?(?:done|complet\w*|tasks?|todos?|items?|habits?)|mark(?:s|ed|ing)? (?:[\w-]+ ){0,2}(?:as )?(?:done|complete|completed|read|paid)|complete[sd]? (?:or \w+ )?(?:a |an |the )?(?:task|todo|to-do|item|habit|chore)s?)\b/gi,
  ],
  ["filter", /\b(?:filter(?:s|ed|ing)?|shows? only|by category|by status)\b/gi],
  ["search", /\b(?:search(?:es|ed|ing)?)\b/gi],
  ["sort", /\b(?:sort(?:s|ed|ing)?|newest first|oldest first|alphabetical(?:ly)?|order(?:ed)? by)\b/gi],
  // Only an app that has a way in is asked to prove it: "logged in the console" and a rule about requests are not one.
  [
    "signIn",
    /\b(?:users?|people|person|owners?|admins?|members?|visitors?|you|i)\s+(?:[\w-]+,?\s+){0,4}?(?:sign|log)s?[- ]in\b|\b(?:sign(?:ing)?[- ]?in|log(?:ging)?[- ]?in)\s+(?:page|form|screen|button|link|with)\b|\b(?:signed|logged)[- ]in\s+(?:users?|person|people|visitors?|members?|owners?|admins?)\b|(?:^|[.:]\s+)(?:sign|log)\s+in\b/gi,
  ],
  ["signOut", /\b(?:sign(?:s|ed|ing)?[- ]out|log(?:s|ged|ging)?[- ]out|logout)\b/gi],
];

const KEPT = /\b(?:save[sd]?|saving|persist\w*|store[sd]?|keeps?|kept|remember\w*|reload\w*|refresh\w*|restart\w*|surviv\w*|database|local ?storage|still there)\b/i;
const NOT_BEFORE = /\b(?:no|not|never|cannot|can't|without)\s+(?:\w+\s+)?$/i;
const EDIT_TARGET = /edit|rename|update|change/i;
const DELETE_TARGET = /delete|remove|clear|trash|discard/i;
const SIGN_IN_TARGET = /sign[- ]?in|log[- ]?in|register|sign[- ]?up/i;
const SIGN_OUT_TARGET = /sign[- ]?out|log[- ]?out/i;

const PHRASES: Readonly<Record<Exclude<Behaviour, "option" | "control">, string>> = {
  create: "that what is added is saved",
  change: "that editing works",
  delete: "that deleting works",
  tick: "that ticking off is saved",
  filter: "that the filter shows the right items",
  search: "that search finds the right items",
  sort: "that sorting puts items in the right order",
  signIn: "that signing in works",
  signOut: "that signing out ends the session",
};

/** A sentence part about what is not offered: there is nothing in it to try. */
const NOT_OFFERED = /\b(?:(?:may|can|must|shall|should|will|could|do|does|is|are)(?: not| never|n't)|cannot|can't|nobody|no one|never)\b\s*:?[^.\n]*/gi;

const textOf = (requirement: CoverageRequirement): string => `${requirement.title ?? ""}. ${requirement.text}`.replace(NOT_OFFERED, "");

function says(text: string, pattern: RegExp): boolean {
  return [...text.matchAll(pattern)].some(
    (match) => !NOT_BEFORE.test(text.slice(Math.max(0, match.index - 24), match.index)) && !/\b(?:no|not|never|without|cannot|can't)\b/i.test(match[0]),
  );
}

interface Wanted {
  readonly behaviour: Behaviour;
  readonly subject?: string;
  readonly requirementId: string;
}

/** What a person can see that the requirements promise: each behaviour once, with the requirement that first names it. */
export function requiredBehaviours(requirements: readonly CoverageRequirement[]): Wanted[] {
  const wanted = new Map<string, Wanted>();
  const want = (behaviour: Behaviour, requirementId: string, subject?: string): void => {
    const key = `${behaviour} ${subject ?? ""}`;
    if (!wanted.has(key)) wanted.set(key, { behaviour, requirementId, ...(subject === undefined ? {} : { subject }) });
  };
  for (const requirement of requirements) {
    // Who may do what, and what holds everywhere, belong to the whole app: no one feature can be asked to show them.
    if (/^(?:ACTOR|QUAL)-/.test(requirement.id)) continue;
    const text = textOf(requirement);
    for (const [behaviour, pattern] of VERBS) if (says(text, pattern)) want(behaviour, requirement.id);
    for (const match of text.matchAll(/(?<![\w-])--[a-z][a-z0-9-]*/g)) {
      if (match[0] !== "--help" && match[0] !== "--version") want("option", requirement.id, match[0]);
    }
    for (const match of text.matchAll(/\?([a-z_][a-z0-9_]*)=/gi)) want("option", requirement.id, `?${match[1]!}=`);
    for (const match of text.matchAll(/["“]([^"”\n]{2,40})["”]\s+(?:button|link|checkbox|filter|tab)\b/g)) want("control", requirement.id, match[1]!);
  }
  return [...wanted.values()];
}

type Step = JourneyStep;

const isAction = (step: Step): boolean => ["goto", "click", "fill", "request", "run", "reload"].includes(step.do);
const isPresent = (step: Step): boolean => ["expectText", "expectBody", "expectValue", "expectOrder", "expectChecked", "expectCount"].includes(step.do);
const isAbsent = (step: Step): boolean => ["expectNoText", "expectNoBody", "expectGone", "expectCount"].includes(step.do);
const isReread = (step: Step): boolean => step.do === "reload" || step.do === "goto" || (step.do === "request" && step.method === "GET");
const isClick = (step: Step, target: RegExp): boolean => step.do === "click" && target.test(step.target);

/** The expectations that follow step `index`, up to the next thing done. */
function outcome(steps: readonly Step[], index: number): Step[] {
  const found: Step[] = [];
  for (let next = index + 1; next < steps.length && !isAction(steps[next]!); next += 1) found.push(steps[next]!);
  return found;
}

const after = (steps: readonly Step[], index: number, test: (step: Step) => boolean): boolean => steps.slice(index + 1).some(test);

/** Looked at again after reading the data afresh. */
function stillSo(steps: readonly Step[], index: number, test: (step: Step) => boolean): boolean {
  return steps.some((step, at) => at > index && isReread(step) && outcome(steps, at).some(test));
}

function proves(steps: readonly Step[], wanted: Wanted, kept: boolean): boolean {
  const some = (test: (step: Step, index: number) => boolean): boolean => steps.some(test);
  switch (wanted.behaviour) {
    case "create":
      return some((step, i) => {
        if (step.do === "run") return outcome(steps, i).some(isPresent);
        const writes = step.do === "click" || (step.do === "request" && (step.method === "POST" || step.method === "PUT"));
        return writes && after(steps, i, isPresent) && (!kept || stillSo(steps, i, isPresent));
      });
    case "change":
      return some((step, i) => {
        const edits = (step.do === "request" && (step.method === "PATCH" || step.method === "PUT")) || isClick(step, EDIT_TARGET);
        // The new value is there and the old one is not: an edit that makes a second copy is seen.
        return edits && after(steps, i, isPresent) && after(steps, i, isAbsent) && (!kept || stillSo(steps, i, (s) => isPresent(s) || isAbsent(s)));
      });
    case "delete":
      return some((step, i) => {
        const deletes = (step.do === "request" && step.method === "DELETE") || isClick(step, DELETE_TARGET);
        // The one deleted is gone and another one is still there.
        return deletes && after(steps, i, isAbsent) && after(steps, i, isPresent) && (!kept || stillSo(steps, i, isAbsent));
      });
    case "tick":
      return some((step, i) => step.do === "click" && after(steps, i, (s) => s.do === "expectChecked") && (!kept || stillSo(steps, i, (s) => s.do === "expectChecked")));
    case "filter":
    case "search":
      return some((step, i) => {
        const narrows =
          step.do === "fill" ||
          (step.do === "request" && step.method === "GET" && step.path.includes("?")) ||
          // A button that saves or removes something is not a filter.
          (wanted.behaviour === "filter" && step.do === "click" && !DELETE_TARGET.test(step.target) && !/add|save|submit|create/i.test(step.target));
        if (!narrows) return false;
        const seen = outcome(steps, i);
        return seen.some(isAbsent) && seen.some(isPresent);
      });
    case "sort":
      return some((step) => step.do === "expectOrder");
    case "signIn":
      return some((step, i) => {
        const signs = isClick(step, SIGN_IN_TARGET) || (step.do === "request" && step.method === "POST" && /login|signin|sign-in|session|register/i.test(step.path));
        return signs && after(steps, i, isPresent);
      });
    case "signOut":
      return some((step, i) => {
        const signsOut = isClick(step, SIGN_OUT_TARGET) || (step.do === "request" && /logout|signout|sign-out|session/i.test(step.path) && step.method !== "GET");
        if (!signsOut) return false;
        return steps.some((later, at) => {
          if (at <= i) return false;
          if (later.do === "request" && later.cookie === "before") return outcome(steps, at).some((s) => s.do === "expectNoBody" || (s.do === "expectStatus" && s.status >= 400));
          return (later.do === "reload" || later.do === "goto") && outcome(steps, at).some(isAbsent);
        });
      });
    case "option": {
      const subject = wanted.subject!;
      return some((step, i) => {
        if (subject.startsWith("--")) return step.do === "run" && step.args.includes(subject) && outcome(steps, i).some((s) => s.do === "expectBody" || s.do === "expectNoBody" || s.do === "expectExit" || s.do === "expectOrder");
        return step.do === "request" && step.path.includes(subject.slice(1)) && outcome(steps, i).some((s) => isAbsent(s) || s.do === "expectOrder");
      });
    }
    case "control": {
      const name = wanted.subject!.toLowerCase();
      return some((step, i) => (step.do === "click" || step.do === "fill") && step.target.toLowerCase().includes(name) && after(steps, i, (s) => !isAction(s)));
    }
  }
}

const phraseOf = (wanted: Wanted): string =>
  wanted.behaviour === "option" ? `what ${wanted.subject!.replace(/^\?|=$/g, "")} changes` : wanted.behaviour === "control" ? `what "${wanted.subject!}" does` : PHRASES[wanted.behaviour];

/** Each promised behaviour the journey does not prove, and each thing it presses and never looks at. */
export function journeyGaps(requirements: readonly CoverageRequirement[], steps: readonly JourneyStep[], options: CoverageOptions = {}): JourneyGap[] {
  const kept = options.keeps === true || requirements.some((requirement) => KEPT.test(textOf(requirement)));
  const gaps: JourneyGap[] = requiredBehaviours(requirements)
    .filter((wanted) => !proves(steps, wanted, kept))
    .map((wanted) => ({ ...wanted, phrase: phraseOf(wanted) }));
  steps.forEach((step, index) => {
    if (step.do !== "click" || after(steps, index, (s) => !isAction(s))) return;
    const name = /name=["']?([^\]"']+)/.exec(step.target)?.[1] ?? step.target;
    gaps.push({ behaviour: "control", subject: name, requirementId: requirements[0]?.id ?? "", phrase: `what "${name}" does` });
  });
  return gaps;
}

/**
 * Adds the proofs that follow from the journey's own steps, so no model is asked again. Only what cannot fail on a
 * correct app is added: a second look where the requirements say the data is kept.
 */
export function strengthenJourney(requirements: readonly CoverageRequirement[], steps: readonly JourneyStep[], options: CoverageOptions & { readonly contracts?: readonly ContractInput[] } = {}): JourneyStep[] {
  const out = [...steps];
  if (out.length === 0) return out;
  const all = requirements.map(textOf).join(" ");
  const kept = options.keeps === true || KEPT.test(all);
  const wanted = new Set(requiredBehaviours(requirements).map((item) => item.behaviour));
  const typed = new Set(out.flatMap((step) => (step.do === "fill" && step.value.trim() !== "" ? [step.value] : [])));
  // Some apps keep what was removed or ticked somewhere else on the screen; nothing is assumed there.
  const movesAway = /\b(?:hide[sd]?|archive[sd]?|trash|undo|moves?|moved|disappear\w*)\b/i.test(all);

  const last = out.at(-1)!;
  const lastAction = [...out].reverse().find(isAction);
  const reloaded = out.some((step) => step.do === "reload");
  if (kept && !reloaded && lastAction?.do === "click") {
    if (last.do === "expectText" && typed.has(last.text) && wanted.has("create")) out.push({ do: "reload" }, last);
    else if (last.do === "expectNoText" && DELETE_TARGET.test(lastAction.target)) out.push({ do: "reload" }, last);
  }
  // A tick box that was the last thing pressed stays ticked.
  if (wanted.has("tick") && !movesAway && last === lastAction && last.do === "click" && /checkbox/i.test(last.target)) {
    out.push({ do: "expectChecked", target: last.target, checked: true });
    if (kept) out.push({ do: "reload" }, { do: "expectChecked", target: last.target, checked: true });
  }

  // Signed out by request: the cookie from before no longer shows what was private.
  const signOut = out.findIndex((step) => step.do === "request" && step.method !== "GET" && /logout|signout|sign-out/i.test(step.path));
  if (signOut >= 0 && !out.some((step) => step.do === "request" && step.cookie === "before")) {
    for (let index = signOut - 1; index >= 0; index -= 1) {
      const step = out[index]!;
      // Only an answer about the signed-in person: a public list stays the same after a sign-out.
      if (step.do !== "request" || step.method !== "GET" || !/\/(?:me|whoami|session|account|profile)\b/i.test(step.path)) continue;
      const seen = outcome(out, index).find((s) => s.do === "expectBody");
      if (seen?.do !== "expectBody") continue;
      out.push({ ...step, cookie: "before" }, { do: "expectNoBody", contains: seen.contains });
      break;
    }
  }
  // Last, because it changes the password: the proofs above still belong to what the journey did itself.
  return [...out, ...passwordSteps(steps, options.contracts ?? [])];
}

const SIGN_IN = /\/(?:log-?in|sign-?in)$/i;
const PASSWORD_SIGN_IN = /\/(?:log-?in|sign-?in|sessions?)$/i;

const jsonObject = (value: string | undefined): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(value ?? "");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const codesOf = (contract: ContractInput, from: number, to: number): number[] => (contract.statuses ?? []).map((status) => status.code).filter((code) => code >= from && code < to && code !== 429);

/**
 * The way back after a forgotten password, really tried where the journey itself shows a password that works: change it,
 * find the old one refused and the new one taken. And a reset code nobody made is refused. Built only from the journey's
 * own sign-in request and the contracts' own field names and statuses; where one of them is not clear, nothing is added.
 */
export function passwordSteps(steps: readonly JourneyStep[], contracts: readonly ContractInput[]): JourneyStep[] {
  const writes = contracts.filter((contract) => /^(?:POST|PUT|PATCH)$/i.test(contract.method ?? "") && !/[:{]/.test(contract.route));
  const called = (route: string): boolean => steps.some((step) => step.do === "request" && samePath(route, step.path));
  const added: JourneyStep[] = [];
  const send = (contract: ContractInput, body: Record<string, unknown>, status: number): void => {
    added.push({ do: "request", method: contract.method!.toUpperCase(), path: contract.route, body: JSON.stringify(body) }, { do: "expectStatus", status });
  };

  const change = writes.find((contract) => /\bcurrentPassword\b/.test(contract.requestType ?? "") && /\bnewPassword\b/.test(contract.requestType ?? ""));
  const signIn = change === undefined ? undefined : writes.find((contract) => contract !== change && PASSWORD_SIGN_IN.test(contract.route) && /\bpassword\b/.test(contract.requestType ?? ""));
  const done = change === undefined ? [] : codesOf(change, 200, 300);
  if (change !== undefined && signIn !== undefined && done.length === 1 && !called(change.route)) {
    // The last sign-in the journey itself expects to work.
    for (let index = steps.length - 2; index >= 0; index -= 1) {
      const step = steps[index]!;
      const next = steps[index + 1]!;
      if (step.do !== "request" || !samePath(signIn.route, step.path) || next.do !== "expectStatus" || next.status >= 300) continue;
      const body = jsonObject(step.body);
      const refused = codesOf(signIn, 400, 500);
      const password = body?.["password"];
      if (body === null || typeof password !== "string" || !refused.includes(401)) break;
      const changed = `${password}-changed`;
      send(signIn, body, next.status);
      send(change, { currentPassword: password, newPassword: changed, ...(/\bconfirm\w*Password\b/.test(change.requestType ?? "") ? { confirmPassword: changed } : {}) }, done[0]!);
      send(signIn, body, 401);
      send(signIn, { ...body, password: changed }, next.status);
      break;
    }
  }

  const redeem = writes.find((contract) => /reset|recover|forgot/i.test(contract.route) && /\bcode\b/.test(contract.requestType ?? "") && /\bnewPassword\b/.test(contract.requestType ?? ""));
  const bad = redeem === undefined ? [] : codesOf(redeem, 400, 500);
  if (redeem !== undefined && bad.length === 1 && !called(redeem.route)) send(redeem, { code: "AAAAA-AAAAA-AAAAA-AAAAA", newPassword: "not-a-real-password-1" }, bad[0]!);

  return steps.length === 0 || steps.length + added.length > MOST_STEPS ? [] : added;
}
/** A class or a workout has "sessions" too: that is a sign-in only under an auth path, or with a password. */
const SESSION = /\/sessions?$/i;
const AUTH_PATH = /\/auth[\w-]*\//i;
export const ACCOUNT_ROUTE = /set-?up|sign-?up|register/i;

/**
 * Every journey runs alone on an app as on its first day, so what it uses it must make itself: a thing named in a
 * control ("Quantity for Sourdough") is typed or sent earlier, and an account is set up before it is signed in to.
 */
function unmadeData(steps: readonly JourneyStep[], accountRoutes: readonly string[]): string[] {
  const out: string[] = [];
  const made: string[] = [];
  const seen = new Set<string>();
  let account = false;
  steps.forEach((step, index) => {
    const at = `Step ${String(index + 1)}`;
    const path = step.do === "goto" || step.do === "request" ? step.path : "";
    if (ACCOUNT_ROUTE.test(path)) account = true;
    const password = step.do === "request" && /"password"/i.test(step.body ?? "");
    const signsIn = (step.do === "goto" || (step.do === "request" && step.method === "POST")) && (SIGN_IN.test(path) || (SESSION.test(path) && (AUTH_PATH.test(path) || password)));
    const refused = steps[index + 1]?.do === "expectStatus" && (steps[index + 1] as { status: number }).status >= 400;
    if (signsIn && !refused && !account && accountRoutes.length > 0 && !seen.has("account")) {
      seen.add("account");
      out.push(`${at} signs in, but this journey never set the account up, and it starts on an empty app. First go to ${accountRoutes[0]!} and make the account.`);
    }
    if (step.do === "fill" || step.do === "click") {
      // "for Sourdough" names a thing that must already be there; "for notifications" does not.
      const thing = /\bfor ([A-Z0-9][\w'-]*)/.exec(step.target)?.[1];
      if (thing !== undefined && !seen.has(thing) && !made.some((value) => value.toLowerCase().includes(thing.toLowerCase()))) {
        seen.add(thing);
        out.push(`${at} uses "${thing}", which nothing in this journey made, and it starts on an empty app: no other journey's data is there. First add the steps that create it.`);
      }
    }
    if (step.do === "fill") made.push(step.value);
    if (step.do === "request") made.push(step.body ?? "");
  });
  return out;
}

/** A step's path against a contract's route: `{id}`, `:id` and the value in their place are the same. */
function samePath(route: string, path: string): boolean {
  const want = route.split("/");
  const got = path.split(/[?#]/)[0]!.split("/");
  return want.length === got.length && want.every((part, i) => part === got[i] || /^(?::|\{)/.test(part));
}

/** A made-up id in a request body, such as "productId":"p-1". */
const WRITTEN_ID = /"\w*(?:Id|_id)"\s*:\s*"([a-z]+[-_]\d+)"/gi;

/**
 * Journey steps that no correct app can pass: an id asked for before any request answered with one, a placeholder
 * nothing fills, or an id written in advance that nothing earlier sent. Each message says what to write instead.
 */
export function impossibleSteps(steps: readonly JourneyStep[], contracts: readonly ContractInput[] = [], accountRoutes: readonly string[] = []): string[] {
  const out: string[] = [];
  const sent: string[] = [];
  let answered = false;
  out.push(...unmadeData(steps, accountRoutes));
  steps.forEach((step, index) => {
    if (step.do !== "request") return;
    const at = `Step ${String(index + 1)} (${step.method} ${step.path})`;
    const said = `${step.path} ${step.body ?? ""}`;
    const other = /\{(?!id\})\w+\}|\/:\w+/.exec(step.path)?.[0];
    if (other !== undefined) out.push(`${at}: nothing fills ${other.replace("/", "")}; only {id} is filled.`);
    else if (said.includes("{id}") && !answered) out.push(`${at} uses {id} before any request answered with one. First add the request that creates the thing.`);
    const next = steps[index + 1];
    const refused = next?.do === "expectStatus" && next.status >= 400;
    for (const match of refused ? [] : (step.body ?? "").matchAll(WRITTEN_ID)) {
      if (!sent.some((earlier) => earlier.includes(match[1]!))) out.push(`${at} sends the id ${match[1]!}, which nothing in this journey created. First add the request that creates that thing and write {id} here.`);
    }
    const expected = next?.do === "expectStatus" ? next.status : 0;
    const contract = contracts.find((item) => item.method?.toUpperCase() === step.method && samePath(item.route, step.path));
    const good = (contract?.statuses ?? []).map((status) => status.code).filter((code) => code < 300);
    // Refusals the contract does not list (401, 404) are fair to expect; another success status is a second truth.
    if (expected >= 200 && expected < 300 && good.length > 0 && !good.includes(expected)) {
      out.push(`${at} expects ${String(expected)}, but contract ${contract!.id} answers ${good.join(" or ")}. Use the contract's status.`);
    }
    sent.push(said);
    answered = true;
  });
  return out;
}

export interface ProvableCapability {
  readonly id: string;
  readonly title: string;
  readonly story: string;
  readonly acceptance: readonly { readonly when: string; readonly then: string }[];
}

/**
 * Which acceptance cases ("CAP-id#2") the journey shows. A case counts when the plan names it and the steps show
 * every behaviour the capability promises; the rest are open.
 */
export function acceptanceProof(capabilities: readonly ProvableCapability[], proves: readonly string[], steps: readonly JourneyStep[]): { proven: string[]; open: string[] } {
  const proven: string[] = [];
  const open: string[] = [];
  for (const capability of capabilities) {
    const text = [capability.story, ...capability.acceptance.map((one) => `${one.when}, then ${one.then}.`)].join(" ");
    const borne = steps.length > 0 && journeyGaps([{ id: capability.id, title: capability.title, text }], steps).every((gap) => gap.behaviour === "control");
    capability.acceptance.forEach((_, index) => {
      const ref = `${capability.id}#${String(index + 1)}`;
      (borne && proves.includes(ref) ? proven : open).push(ref);
    });
  }
  return { proven, open };
}
