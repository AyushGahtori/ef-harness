/**
 * n) What a person saw on one screen is saved by another action: what if it changed in between, or the same request
 * comes again with other content? o) What shows on a screen is not left as a question only the design has.
 */
import { visibleTopics } from "../product-plan/visible.js";
import { quote } from "./shared.js";
import type { ConsistencyPlan, Finding, PlanContract } from "./types.js";

const WRITES = /^(?:POST|PUT|PATCH)$/i;
/** A rate counts only where its column says it is money: a heart rate or a frame rate is not charged. */
const VALUE = /(?:^|_)(price|fee|amount|cost|rate(?=_(?:minor|cents)))(?:_|$)/i;
const TOTAL = /(?:^|_)total(?:_|$)/i;
/** The same as a field of a written-out answer: `priceMinor`, `total_minor`. */
const VALUE_FIELD = /\b(?:\w*(?:Price|Fee|Amount|Cost|Total)\w*|(?:price|fee|amount|cost|total)\w*|\w+_(?:price|fee|amount|cost|total)\w*)\s*\??\s*:/;
const SENT_VALUE = /\b\w*(?:price|fee|amount|cost|total|rate|version|seen)\w*\s*\??\s*:/i;
const SAYS_CHANGED = /\b(?:price|fee|amount|cost|total|rate|value)s?\b[^.;]{0,40}\b(?:chang|differ|no longer|not the|out of date)|\b(?:chang|differ)\w*\b[^.;]{0,40}\b(?:price|fee|amount|cost|total|rate)s?\b/i;
const ONCE_FIELD = /\b((?:idempotency|request|once|submission)Key|idempotency_key)\b/i;
const OTHER_CONTENT =
  /\b(?:same|that) (?:\w+ ){0,2}key\b[^.;]{0,60}\b(?:other|different|changed)\b|\b(?:other|different|changed)\b[^.;]{0,60}\b(?:same|that) (?:\w+ )?key\b|\b(?:new|fresh|another) (?:\w+ )?key\b[^.;]{0,60}\b(?:chang|differ)|\b(?:chang|differ)\w*\b[^.;]{0,60}\b(?:new|fresh|another) (?:\w+ )?key\b/i;

const singular = (table: string): string => table.replace(/ies$/, "y").replace(/s$/, "");
const camelId = (table: string): string => `${singular(table).replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase())}Id`;
const plainName = (word: string): string => singular(word.toLowerCase().replace(/[-_]/g, ""));
const designLines = (plan: ConsistencyPlan, contract: PlanContract): string[] => [
  contract.text,
  ...contract.statuses.map((one) => one.when),
  ...plan.sharedRules,
  ...plan.risks.map((risk) => `${risk.text} ${risk.mitigation}`),
  ...plan.flows.flatMap((flow) => flow.failureModes),
];

type Table = ConsistencyPlan["entities"][number];

/**
 * The tables an address writes, by structure: the one its route or its answer's type names, and that one's own rows
 * (`orders` has `order_items`).
 */
function writtenTables(plan: ConsistencyPlan, contract: PlanContract): Table[] {
  const last = contract.route.split("/").filter((part) => part !== "" && !/^[:{]/.test(part)).at(-1) ?? "";
  const type = /^([A-Z]\w*)(?:\[\])?$/.exec(contract.responseType.trim())?.[1] ?? "";
  const names = [last, type].filter((name) => name !== "").map(plainName);
  return plan.entities.filter((entity) => names.some((name) => plainName(entity.table) === name || entity.table.toLowerCase().startsWith(`${name}_`)));
}

const valueOf = (table: Table): string | undefined => table.columns.map((column) => VALUE.exec(column)?.[1]?.toLowerCase()).find(Boolean);
const keeps = (table: Table, word: string): boolean => table.columns.some((column) => VALUE.exec(column)?.[1]?.toLowerCase() === word || TOTAL.test(column));

/**
 * Whether this action saves or charges a value of `source` that the person only saw: it writes a table that keeps the
 * price or a total, or answers with it as agreed. Changing the value itself writes `source` and is not this. A list that
 * keeps only which things were chosen is not either. Where the tables cannot be told: no.
 */
function savesValue(plan: ConsistencyPlan, contract: PlanContract, source: Table, word: string): boolean {
  const written = writtenTables(plan, contract);
  if (written.includes(source)) return false;
  if (written.length > 0) return written.some((table) => keeps(table, word));
  return VALUE_FIELD.test(contract.responseType);
}

/** A value of one table that another one keeps a copy or a total of. */
function copiedValues(plan: ConsistencyPlan): { source: Table; word: string }[] {
  return plan.entities.flatMap((source) => {
    const word = valueOf(source);
    if (word === undefined) return [];
    const id = `${singular(source.table)}_id`;
    const copied = plan.entities.some((other) => other !== source && other.columns.includes(id) && keeps(other, word));
    const totalled = plan.entities.some((other) => other !== source && other.columns.some((column) => TOTAL.test(column)) && plan.entities.some((rows) => rows.table.startsWith(`${singular(other.table)}_`) && rows.columns.includes(id)));
    return copied || totalled ? [{ source, word }] : [];
  });
}

function seenAndSaved(plan: ConsistencyPlan): Finding[] {
  const found: Finding[] = [];
  for (const { source, word } of copiedValues(plan)) {
    const id = new RegExp(`\\b${camelId(source.table)}\\b`);
    for (const contract of plan.contracts) {
      if (!WRITES.test(contract.method) || !id.test(contract.requestType) || !savesValue(plan, contract, source, word)) continue;
      const refused = contract.statuses.some((one) => one.code === 409 || one.code === 412 || (one.code >= 400 && SAYS_CHANGED.test(one.when)));
      if (SENT_VALUE.test(contract.requestType) && refused) continue;
      found.push({
        check: "n",
        trust: "block",
        place: `${contract.method} ${contract.route}`,
        sides: [
          `A person sees the ${word} on one screen and this action saves a copy of it later`,
          `the request does not send the ${word} they saw, or no answer says that it has changed`,
        ],
        change: `The request sends the ${word} the person saw; when it is no longer the ${word}, answer 409 with its own error code, save nothing, and the screen shows the new one. The product plan's case says the same.`,
        plain: `If a ${word} changes while somebody is looking at it, they could get a ${word} they never saw.`,
        part: { kind: "design" },
      });
    }
    const handled = plan.contracts.some((contract) => contract.statuses.some((one) => one.code >= 400 && SAYS_CHANGED.test(one.when)));
    const cases = (plan.product?.capabilities ?? []).flatMap((item) => item.failure_cases).filter((item) => SAYS_CHANGED.test(item.goes_wrong));
    if (!handled || cases.length === 0 || cases.some((item) => /\b(?:new|refus\w*|again|told|confirm\w*)\b/i.test(item.sees))) continue;
    found.push({
      check: "n",
      // Read from two sentences alone, so it starts no repair.
      trust: "warn",
      place: `PRODUCT.md: ${cases[0]!.goes_wrong}`,
      sides: [`The product plan says ${quote(cases[0]!.sees)}`, `the design refuses the action and shows the new ${word}`],
      change: "The case in the product plan has to say what the design does.",
      plain: `For the case that ${cases[0]!.goes_wrong}, the plan says two different things.`,
      part: { kind: "product" },
    });
  }
  return found;
}

/**
 * A repeated key: what the same key with other content gets. By structure it is said by a 409 or 422 status, or by a
 * rule that names the address and the key. A plan with neither is at fault. One whose 409 or 422 may mean something else
 * is only worth a warning.
 */
function sentAgain(plan: ConsistencyPlan): Finding[] {
  return plan.contracts.flatMap((contract) => {
    const field = ONCE_FIELD.exec(contract.requestType)?.[1];
    if (!WRITES.test(contract.method) || field === undefined) return [];
    const lines = designLines(plan, contract);
    if (lines.some((line) => OTHER_CONTENT.test(line))) return [];
    const named = new RegExp(`\\b${field}\\b`);
    if (plan.sharedRules.some((rule) => named.test(rule) && (rule.includes(contract.route) || rule.includes(contract.id)))) return [];
    const refusals = contract.statuses.filter((one) => one.code === 409 || one.code === 422);
    if (refusals.some((one) => /\b(?:key|schl[üu]ssel)\b|idempoten/i.test(one.when))) return [];
    return [
      {
        check: "n" as const,
        trust: refusals.length === 0 && contract.statuses.length > 0 ? ("block" as const) : ("warn" as const),
        place: `${contract.method} ${contract.route}, sent again`,
        sides: ["A repeated key returns what was saved the first time", "nothing says what happens when the same key comes with other content"] as const,
        change: "Either the screen makes a new key whenever the content changes, or the same key with other content is answered 409 with its own error code. Say which in the contract.",
        plain: "If an answer is lost and the person changes something before sending again, the change could be lost without a word.",
        part: { kind: "design" as const },
      },
    ];
  });
}

function onlyAsked(plan: ConsistencyPlan): Finding[] {
  const product = plan.product;
  if (product === undefined) return [];
  const settled = new Set(product.assumptions.flatMap((item) => visibleTopics(`${item.text} ${item.why} ${item.if_wrong}`)));
  const page = plan.documents.find((doc) => doc.name === "PRODUCT.md")?.text ?? "";
  return (plan.openQuestions ?? [])
    .filter((item) => visibleTopics(item.question).some((topic) => !settled.has(topic)) && !page.includes(item.question))
    .map((item) => ({
      check: "o",
      // Whether an assumption settles a question is told by its words, so it starts no repair.
      trust: "warn",
      place: "Open questions in ARCHITECTURE.md",
      sides: [`It asks ${quote(item.question)}`, "the answer shows on a screen and the product plan says nothing about it"],
      change: "Say it as an assumption of the product plan.",
      plain: `Not decided with you, although you will see it: ${item.question}`,
      part: { kind: "product" },
    }));
}

export function checkChanged(plan: ConsistencyPlan): Finding[] {
  return [...seenAndSaved(plan), ...sentAgain(plan), ...onlyAsked(plan)];
}
