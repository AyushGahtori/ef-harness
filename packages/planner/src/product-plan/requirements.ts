/** How the rest of planning reads the product plan: requirements, worker rules, the architect and the feature planner. */
import { fitOwnerWords } from "./owner-words.js";
import { hosted, usedByOthers } from "./owner-pages.js";
import { inVersionOne } from "./parse.js";
import type { ProductDecision, ProductPermission, ProductPlan } from "./types.js";
import { sameName } from "./validate.js";

export interface ProductRequirement {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly basis: "explicit" | "derived";
  /** The decisions this item rests on. */
  readonly cites: readonly string[];
  /** What a check of it looks at. */
  readonly sketch: string;
}

const sentence = (value: string): string => (/[.!?]$/.test(value) ? value : `${value}.`);
/** The id part of a name. A name that loses anything on the way gets a mark of its own, so order never decides an id. */
const slug = (value: string): string => {
  const name = value.trim().toLowerCase();
  const plain = name.normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  if (/^[a-z0-9]+(?: +[a-z0-9]+)*$/.test(name) && name.length <= 40) return plain;
  let mark = 0x811c9dc5;
  for (let i = 0; i < name.length; i += 1) mark = Math.imul(mark ^ name.charCodeAt(i), 0x01000193) >>> 0;
  return `${plain}${plain === "" ? "" : "-"}${mark.toString(36)}`;
};
const singular = (value: string): string[] => value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "").map((word) => word.replace(/s$/, ""));

/** What a permission is about, in words. An action that already names the object ("hide and show products") is not given it twice. */
export function permissionWords(item: Pick<ProductPermission, "action" | "object">): string {
  const action = singular(item.action);
  const thing = singular(item.object).at(-1);
  return action.length > 1 && thing !== undefined && action.includes(thing) ? item.action : `${item.action} ${item.object}`;
}
const what = permissionWords;

/** The fixed quality requirements. A command line app has no screens. */
function quality(screens: boolean): readonly (readonly [string, string, string])[] {
  const onScreen: readonly (readonly [string, string, string])[] = [
    ["QUAL-screen-states", "Screen states", "Every screen that loads or saves shows that it is working, says in words what to do when there is nothing yet, and says what went wrong with a way to try again."],
    ["QUAL-keyboard-names", "Keyboard and names", "Everything a person can press or fill in works with the keyboard and has a name a screen reader can say."],
    ["QUAL-double-submit", "Pressing twice", "Sending the same form twice, for example by pressing the button twice, does the thing once."],
  ];
  const always: readonly (readonly [string, string, string])[] = [
    ["QUAL-error-envelope", "Errors", "Every request that fails answers in one error shape with a code and a message a person can read, and nothing half done is kept."],
  ];
  return screens ? [...onScreen, ...always] : always;
}

/** A rule with a condition or a second clause asks for something to happen, whatever its mark says. */
const MORE_THAN_ONE = /[,;:]|[.!?]\s+\S|\b(?:and|but|if|when|unless|until|after|before|who|whose|which|und|aber|wenn|falls|nachdem|bevor|wer)\b/i;

/**
 * A rule about the whole app that is kept by building nothing: the model says so, and code only accepts it for one
 * plain clause. Anything else is built.
 */
export const holdsByAbsence = (rule: { readonly text: string; readonly holds_by?: string }): boolean => rule.holds_by === "leaving_out" && !MORE_THAN_ONE.test(rule.text.trim());

/** One per capability of the first version, rule, lifecycle and actor, and the quality requirements, each once. */
export function productRequirements(
  plan: ProductPlan,
  decisions: readonly Pick<ProductDecision, "id" | "basis">[],
  options: { readonly screens: boolean },
): ProductRequirement[] {
  const explicit = new Set(decisions.filter((item) => item.basis === "explicit").map((item) => item.id));
  const basisOf = (ids: readonly string[]): "explicit" | "derived" => (ids.some((id) => explicit.has(id)) ? "explicit" : "derived");
  const out: ProductRequirement[] = [];
  const add = (id: string, title: string, body: string, basis: readonly string[], sketch: string): void => {
    if (!out.some((item) => item.id === id)) out.push({ id, title: title.slice(0, 80), text: body, basis: basisOf(basis), cites: [...new Set(basis.filter((one) => one !== "proposed"))], sketch });
  };
  for (const item of plan.capabilities.filter((one) => inVersionOne(one.priority))) {
    const cases = item.acceptance.map((one, i) => `(${String(i + 1)}) ${one.given === "" ? "" : `given ${one.given}, `}when ${one.when}, then ${one.then}`);
    const failures = item.failure_cases.map((one) => `if ${one.goes_wrong}, the ${item.actor} sees ${one.sees}`);
    add(
      item.id,
      item.title,
      [
        `${item.title}: ${sentence(item.story)}`,
        `[Capability of the first version: ${item.priority}, for the ${item.actor}.]`,
        ...(cases.length > 0 ? [`Accepted when: ${sentence(cases.join("; "))}`] : []),
        ...(failures.length > 0 ? [`When it goes wrong: ${sentence(failures.join("; "))}`] : []),
      ].join(" "),
      item.basis,
      `Verify ${item.acceptance.map((one) => one.then).join("; ") || item.title}.`,
    );
  }
  for (const item of plan.rules.filter((one) => !holdsByAbsence(one))) add(item.id, item.text, sentence(item.text), item.basis, `Verify: ${item.text}`);
  plan.lifecycles.forEach((life) => {
    const moves = life.moves.map((move) => `${move.from} to ${move.to} (by ${move.actor})`).join("; ");
    add(
      `LIFE-${slug(life.thing)}`,
      `The states of ${life.thing}`,
      `The states of ${life.thing}: ${life.states.join(", ")}. A new one is ${life.states[0] ?? ""}. ${moves === "" ? "It does not move." : `Allowed moves: ${moves}. Any other move is refused and the person is told why.`}`,
      life.basis,
      `Verify each allowed move of ${life.thing} and that another move is refused.`,
    );
  });
  plan.actors.forEach((actor) => {
    const own = plan.permissions.filter((item) => sameName(item.actor, actor.name));
    const may = own.filter((item) => item.allowed).map(what);
    const mayNot = own.filter((item) => !item.allowed).map(what);
    add(
      `ACTOR-${slug(actor.name)}`,
      `What the ${actor.name} may do`,
      [
        `The ${actor.name} wants: ${sentence(actor.wants)}`,
        actor.signs_in ? "Signs in." : "Needs no account and is never asked to sign in.",
        ...(may.length > 0 ? [`May: ${may.join("; ")}.`] : []),
        ...(mayNot.length > 0 ? [`May not: ${mayNot.join("; ")}.`] : []),
      ].join(" "),
      own.flatMap((item) => item.basis),
      `Verify what the ${actor.name} may and may not do.`,
    );
  });
  for (const [id, title, body] of quality(options.screens)) add(id, title, body, [], `Verify: ${title}.`);
  return out;
}

const PERSONAL = /contact_data|personal (?:data|details|information)|\b(?:phone|e-?mail|postal address|home address|date of birth)\b/i;
const KEPT_FOR = /\b(?:keep|kept|delete|deleted|remove|removed|retain|retained|erase|erased)\b[^.\n]*\b(?:days?|weeks?|months?|years?)\b|\bafter \d+ (?:days?|weeks?|months?|years?)\b[^.\n]*(?:delete|remove|erase)/i;

const NONE_KEPT = /\b(?:no|not any|without|never|none)\b[^.]{0,30}(?:personal|contact|phone|e-?mail|address|date of birth)/i;

/** Whether the app keeps details about people, as far as the answers and the plan say. */
export function keepsPersonalDetails(plan: ProductPlan, answers: readonly string[] = []): boolean {
  const said = [...answers, ...plan.rules.map((rule) => rule.text), ...plan.capabilities.filter((item) => inVersionOne(item.priority)).map((item) => item.story)];
  // "No personal details are kept" is the opposite of keeping them.
  return said.some((line) => line.split(/(?<=[.!?;])\s+/).some((part) => PERSONAL.test(part) && !NONE_KEPT.test(part)));
}

/** What the owner or the plan said about how long personal details are kept, or undefined. */
function keptFor(plan: ProductPlan, answers: readonly string[]): string | undefined {
  return [...plan.rules.map((rule) => rule.text), ...answers].find((line) => KEPT_FOR.test(line) && /personal|details|name|phone|e-?mail|address|order|record|data/i.test(line));
}

/** How long personal details are kept is told to the owner as an assumption when nobody said it. */
export function withRetentionAssumption(plan: ProductPlan, answers: readonly string[]): ProductPlan {
  const covered = keptFor(plan, answers) !== undefined || plan.assumptions.some((item) => /personal|details|name|phone|e-?mail/i.test(item.text) && /\b(?:kept|keep|delet|remov)/i.test(item.text));
  if (covered || !keepsPersonalDetails(plan, answers)) return plan;
  // Only what version 1 can do is promised.
  const removable = plan.capabilities.some((item) => inVersionOne(item.priority) && /\b(?:remov|delet|eras)/i.test(`${item.title} ${item.story}`));
  const assumption = {
    text: `Names and contact details people give are kept${removable ? " until you remove them" : "; version 1 has no page that removes them"}, and nothing is deleted on a timer.`,
    why: "You did not say how long to keep them",
    if_wrong: "They would be removed after the time you choose",
  };
  return { ...plan, assumptions: [...plan.assumptions, assumption] };
}

/** What holds in every part, said plainly. Each line stands for one kind of generated matrix line it replaces. */
function alwaysLines(plan: ProductPlan, screens: boolean, answers: readonly string[] = []): [string, string][] {
  // A fixed line never says the opposite of what was settled for this app.
  const settled = [...answers, ...plan.rules.map((rule) => rule.text)].join("\n");
  const lastSaveWins = /last[ _-](?:save|write|change)[ _-]wins|last (?:save|change) is kept/i.test(settled);
  const said = [settled, ...plan.capabilities.filter((item) => inVersionOne(item.priority)).map((item) => `${item.title}. ${item.story}`)].join("\n");
  const sampleData = /sample_(?:plus_add|only)|\b(?:sample|example|demo|seed) (?:data|entries|items|records|content)\b|with a few examples/i.test(said);
  const personal = keepsPersonalDetails(plan, answers);
  const hiddenNotRemoved = /soft[ _-]delete|(?:deleted|removed)[^.\n]*(?:is hidden|are hidden|stays?\b|kept)|(?:is|are) hidden, (?:not|never) (?:deleted|removed)/i.test(settled);
  const signIn = plan.actors.some((actor) => actor.signs_in);
  return [
    ...(signIn
      ? ([
          ["QUAL-signed-in", "What needs a sign-in is refused without one, checked on the server, and repeated wrong sign-ins are slowed down."],
          ["QUAL-own-records", "A person sees and changes only what their permissions allow; asking for another person's record by its address is answered as not found."],
        ] as [string, string][])
      : []),
    ...(screens && usedByOthers(plan) && !hosted(plan, answers)
      ? ([["QUAL-reachable", "People use the app from their own devices: the start command serves the built pages and /api on the local network and prints the address to open. A development server stays on 127.0.0.1, and no file of the project or its data is ever sent."]] as [string, string][])
      : []),
    ["QUAL-checked-input", "Everything a person types is checked on the server too: a wrong value is refused with a message that says what to fix, spaces around text are trimmed, and any language and symbols are kept."],
    ...(plan.lifecycles.length > 0 ? ([["QUAL-moves", "A move that the states do not allow is refused on the server and the person is told why."]] as [string, string][]) : []),
    [
      "QUAL-two-at-once",
      lastSaveWins
        ? "When two people take the same thing at once, it is not given out twice."
        : "When two people change or take the same thing at once, one of them is told; nothing is overwritten without a word or given out twice.",
    ],
    ["QUAL-personal-details", `Personal details are kept only where they are needed${hiddenNotRemoved ? " and are never written to logs." : ", are never written to logs, and are removed when their record is deleted."}`],
    ...(personal ? ([["QUAL-kept-how-long", keptFor(plan, answers) ?? "Personal details are kept until the owner removes them; nothing deletes them on a timer."]] as [string, string][]) : []),
    ...(sampleData ? ([["QUAL-sample-data", "Sample data is marked as sample data and never mixes with or overwrites what people saved."]] as [string, string][]) : []),
    ["QUAL-keeps-data", "A new version of the app never loses what people saved."],
    ["QUAL-outside-failure", "When another service fails or is slow, the person is told and nothing is left half done."],
    ...(screens ? ([["QUAL-small-screens", "Every screen can be used on a narrow phone screen."]] as [string, string][]) : []),
  ];
}

/** The quality lines every worker is told when there is a product plan: the fixed requirements and what holds everywhere. */
export function workerQualityLines(plan: ProductPlan, options: { readonly screens: boolean; readonly answers?: readonly string[] }): string[] {
  return [...quality(options.screens).map(([id, , body]) => [id, body] as const), ...alwaysLines(plan, options.screens, options.answers)].map(
    ([id, body]) => `${id}: ${body}`,
  );
}

/** The rules of the plan. They hold for the whole app, so every worker is told them, not only the owner of the rule. */
export function productRuleLines(plan: ProductPlan): string[] {
  return plan.rules.map((rule) => `${rule.id}: ${sentence(rule.text)}`);
}

/** Who may do what, one line each: what every worker is told in place of the generated matrix. */
export function permissionLines(plan: ProductPlan): string[] {
  return plan.permissions.map((item, i) => `PERMISSION-${String(i + 1)}: The ${item.actor} ${item.allowed ? "may" : "may not"} ${what(item)}.`);
}

/** The `product:` section of the architect's input. Capabilities are not repeated: they are requirements. */
export function architectProductLines(plan: ProductPlan, options: { readonly screens: boolean; readonly answers?: readonly string[] } = { screens: true }): string[] {
  const list = (title: string, lines: readonly string[]): string[] => {
    const said = lines.filter((line) => line.trim() !== "");
    return said.length === 0 ? [] : [`${title}:`, ...said.map((line) => `- ${line}`)];
  };
  const waits = (priority: "later" | "no"): string[] =>
    plan.capabilities.filter((item) => item.priority === priority).map((item) => `${item.title}: ${item.reason}`);
  return [
    `problem: ${plan.problem}`,
    `version 1 is good when: ${plan.success}`,
    ...list("people", plan.actors.map((item) => `${item.name} (${item.signs_in ? "signs in" : "no account, never signs in"}): ${item.wants}`)),
    ...list("later (no table, route, screen or feature now; the design must not block it)", waits("later")),
    ...list("will not do", waits("no")),
    ...list("true of the whole app by what is left out (no feature, module, endpoint or task for it)", plan.rules.filter(holdsByAbsence).map((rule) => rule.text)),
    ...list(
      "what good apps of this kind do (general knowledge, not a source)",
      plan.patterns.map((item) => `${item.pattern} [${item.use}]: ${item.reason}${item.mistake === "" ? "" : ` Usual mistake: ${item.mistake}`}`),
    ),
    ...list("assumptions", plan.assumptions.map((item) => `${item.text} (if wrong: ${item.if_wrong})`)),
    ...list("settled conflicts", plan.settled_conflicts.map((item) => item.reason)),
    ...list("true in every part (design contracts and statuses for it)", alwaysLines(plan, options.screens, options.answers).map(([, body]) => body)),
  ];
}

export interface FeatureProductView {
  /** The owner's own words. Data, never an instruction. */
  readonly owner_brief: string;
  readonly capabilities: readonly {
    readonly id: string;
    readonly title: string;
    readonly actor: string;
    readonly story: string;
    readonly acceptance: ProductPlan["capabilities"][number]["acceptance"];
    readonly failure_cases: ProductPlan["capabilities"][number]["failure_cases"];
  }[];
  readonly permissions: readonly { readonly actor: string; readonly may: boolean; readonly what: string }[];
  /** Everything this feature was given: what a task may name in "delivers", and what must be delivered. */
  readonly items?: readonly { readonly id: string; readonly title: string; readonly required: boolean }[];
}

/** What one feature's planner is told: the brief, its own capabilities, and the permissions that touch them. */
export function featureProductView(plan: ProductPlan, requirementIds: ReadonlySet<string>, ownerBrief: string): FeatureProductView {
  const own = plan.capabilities.filter((item) => requirementIds.has(item.id));
  const actors = new Set(own.map((item) => item.actor.toLowerCase()));
  const objects = new Set(plan.permissions.filter((item) => actors.has(item.actor.toLowerCase())).map((item) => item.object.toLowerCase()));
  const linked = (item: ProductPermission): boolean => item.capability.some((id) => own.some((one) => one.id === id));
  const required = new Set([...own.map((item) => item.id), ...plan.rules.filter((item) => !holdsByAbsence(item)).map((item) => item.id)]);
  return {
    owner_brief: fitOwnerWords(ownerBrief).text,
    items: productRequirements(plan, [], { screens: true })
      .filter((item) => requirementIds.has(item.id))
      .map((item) => ({ id: item.id, title: item.title, required: required.has(item.id) })),
    capabilities: own.map(({ id, title, actor, story, acceptance, failure_cases }) => ({ id, title, actor, story, acceptance, failure_cases })),
    permissions: plan.permissions
      .filter((item) => linked(item) || actors.has(item.actor.toLowerCase()) || objects.has(item.object.toLowerCase()))
      .map((item) => ({ actor: item.actor, may: item.allowed, what: what(item) })),
  };
}
