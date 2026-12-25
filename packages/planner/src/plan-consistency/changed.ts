/**
 * n) What a person saw on one screen is saved by another action: what if it changed in between, or the same request
 * comes again with other content? o) What shows on a screen is not left as a question only the design has.
 */
import { visibleTopics } from "../product-plan/visible.js";
import { quote } from "./shared.js";
import type { ConsistencyPlan, Finding, PlanContract } from "./types.js";

const WRITES = /^(?:POST|PUT|PATCH)$/i;
const VALUE = /(?:^|_)(price|fee|amount|cost|rate)(?:_|$)/i;
const SENT_VALUE = /\b\w*(?:price|fee|amount|cost|total|rate|version|seen)\w*\s*\??\s*:/i;
const SAYS_CHANGED = /\b(?:price|fee|amount|cost|total|rate|value)s?\b[^.;]{0,40}\b(?:chang|differ|no longer|not the|out of date)|\b(?:chang|differ)\w*\b[^.;]{0,40}\b(?:price|fee|amount|cost|total|rate)s?\b/i;
const ONCE_KEY = /\b(?:idempotency|request|once|submission)Key\b|\bidempotency_key\b/i;
const OTHER_CONTENT =
  /\b(?:same|that) (?:\w+ ){0,2}key\b[^.;]{0,60}\b(?:other|different|changed)\b|\b(?:other|different|changed)\b[^.;]{0,60}\b(?:same|that) (?:\w+ )?key\b|\b(?:new|fresh|another) (?:\w+ )?key\b[^.;]{0,60}\b(?:chang|differ)|\b(?:chang|differ)\w*\b[^.;]{0,60}\b(?:new|fresh|another) (?:\w+ )?key\b/i;

const singular = (table: string): string => table.replace(/ies$/, "y").replace(/s$/, "");
const camelId = (table: string): string => `${singular(table).replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase())}Id`;
const designLines = (plan: ConsistencyPlan, contract: PlanContract): string =>
  [contract.text, ...contract.statuses.map((one) => one.when), ...plan.risks.map((risk) => `${risk.text} ${risk.mitigation}`), ...plan.flows.flatMap((flow) => flow.failureModes)].join(". ");

/** A value of one table that another one keeps a copy of, next to the id it came from. */
function copiedValues(plan: ConsistencyPlan): { source: string; word: string }[] {
  return plan.entities.flatMap((source) => {
    const word = source.columns.map((column) => VALUE.exec(column)?.[1]?.toLowerCase()).find(Boolean);
    if (word === undefined) return [];
    const id = `${singular(source.table)}_id`;
    const copied = plan.entities.some((other) => other !== source && other.columns.includes(id) && other.columns.some((column) => VALUE.exec(column)?.[1]?.toLowerCase() === word));
    return copied ? [{ source: source.table, word }] : [];
  });
}

function seenAndSaved(plan: ConsistencyPlan): Finding[] {
  const found: Finding[] = [];
  for (const { source, word } of copiedValues(plan)) {
    const id = new RegExp(`\\b${camelId(source)}\\b`);
    for (const contract of plan.contracts) {
      if (!WRITES.test(contract.method) || !id.test(contract.requestType)) continue;
      const refused = contract.statuses.some((one) => one.code >= 400 && SAYS_CHANGED.test(one.when));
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
      trust: "block",
      place: `PRODUCT.md: ${cases[0]!.goes_wrong}`,
      sides: [`The product plan says ${quote(cases[0]!.sees)}`, `the design refuses the action and shows the new ${word}`],
      change: "The case in the product plan has to say what the design does.",
      plain: `For the case that ${cases[0]!.goes_wrong}, the plan says two different things.`,
      part: { kind: "product" },
    });
  }
  return found;
}

function sentAgain(plan: ConsistencyPlan): Finding[] {
  return plan.contracts
    .filter((contract) => WRITES.test(contract.method) && ONCE_KEY.test(contract.requestType) && !OTHER_CONTENT.test(designLines(plan, contract)))
    .map((contract) => ({
      check: "n" as const,
      trust: "block" as const,
      place: `${contract.method} ${contract.route}, sent again`,
      sides: ["A repeated key returns what was saved the first time", "nothing says what happens when the same key comes with other content"] as const,
      change: "Either the screen makes a new key whenever the content changes, or the same key with other content is answered 409 with its own error code. Say which in the contract.",
      plain: "If an answer is lost and the person changes something before sending again, the change could be lost without a word.",
      part: { kind: "design" as const },
    }));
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
      trust: "block",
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
