/** f) Every risk is met; k) no inner names; l) personal data; m) the product plan and the design agree on a case. */
import { personColumns } from "../system-arch/risk-cover.js";
import { contentWords, quote, taskText } from "./shared.js";
import type { ConsistencyPlan, Finding } from "./types.js";

const OWNERS_STEP = /\b(?:the owner|the person|you|accepted)\b|\bby hand\b/i;
const PROMISED = /\b(?:is|are|gets?) (?:tested|checked|verified|reviewed|rehearsed)\b/i;
/** A route, a file or a name in backticks: something a task either has or has not. */
const CODE_TOKEN = /`([^`\n]+)`|(\/api\/[\w\-/:{}]+[\w}])|\b([\w-]+(?:\/[\w.-]+)*\.(?:ts|tsx|js|mjs|json|sql|sqlite))\b/g;
const WEAK_WORDS = new Set(["test", "tested", "check", "checked", "verifi", "verified", "once", "launch", "first", "every", "server", "app"]);

function risks(plan: ConsistencyPlan): Finding[] {
  const found: Finding[] = [];
  const texts = plan.tasks.map((task) => new Set(contentWords(taskText(task))));
  for (const risk of plan.risks) {
    for (const clause of risk.mitigation.split(/;|\.\s+/)) {
      const words = [...new Set(contentWords(clause))].filter((word) => !WEAK_WORDS.has(word));
      if (words.length === 0 || OWNERS_STEP.test(clause)) continue;
      const need = Math.ceil(words.length / 2);
      if (texts.some((text) => words.filter((word) => text.has(word)).length >= need)) continue;
      const tokens = [...clause.matchAll(CODE_TOKEN)].map((match) => (match[1] ?? match[2] ?? match[3])!);
      const whole = plan.tasks.map((task) => [taskText(task), ...task.writeScope].join("\n"));
      found.push({
        check: "f",
        // Other words may name the same step, so only a promised test of something written as code, which no task has.
        trust: PROMISED.test(clause) && tokens.some((token) => !whole.some((text) => text.includes(token))) ? "block" : "warn",
        place: `risk ${risk.id.replace(/^risk:/, "")}`,
        sides: [`The plan meets the risk with ${quote(clause)}`, "no task does it and it is not called the owner's own step"],
        change: "Add it to a task, or say that the owner does it.",
        plain: `The plan promises "${clause.trim().replace(/\.$/, "")}", but no step does it.`,
        part: { kind: "design" },
      });
    }
  }
  return found;
}

const SNAKE = /(?<![\w./-])[a-z]+(?:_[a-z0-9]+)+(?![\w/(-]|\.\w)/g;
const INNER_ID = /(?<![\w/])(?:contract|entity|rule|risk|flow|adr|arch|screen|quality|seam):[\w:.-]+|\b(?:CAP|RULE|LIFE|ACTOR)-[a-z][\w-]+|\bD-(?:corpus|proj|product)-[\w-]+/g;

function innerNames(plan: ConsistencyPlan): Finding[] {
  const found: Finding[] = [];
  const known = new Set(plan.entities.flatMap((entity) => [entity.table, ...entity.columns]));
  const report = (place: string, names: readonly string[]): void => {
    const some = [...new Set(names)];
    if (some.length === 0) return;
    found.push({
      check: "k",
      trust: "warn",
      place,
      sides: ["The owner reads this page", `it has names only EF uses: ${some.slice(0, 5).join(", ")}${some.length > 5 ? ` and ${String(some.length - 5)} more` : ""}`],
      change: "Say it in words.",
      plain: "Some pages of the plan use code words.",
      part: { kind: "ef" },
    });
  };
  for (const doc of plan.documents) {
    const prose = doc.text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ").replace(/\]\([^)]*\)/g, "]");
    report(doc.name, [...(prose.match(SNAKE) ?? []).filter((name) => !known.has(name)), ...(prose.match(INNER_ID) ?? [])]);
  }
  report(
    "DECISIONS.md",
    plan.decisions.map((item) => item.value.trim()).filter((value) => value !== "not_applicable" && /^[a-z]+(?:_[a-z0-9]+)+$/.test(value)),
  );
  // A sentence cut to fit a title ends in the middle of a word.
  for (const item of plan.product?.capabilities ?? []) {
    if (item.title.length < 120 || /[.!?]$/.test(item.title)) continue;
    found.push({
      check: "k",
      trust: "block",
      place: `"Comes later" in PRODUCT.md`,
      sides: [`A title reads ${quote(item.title.slice(-60))}`, "it was cut off in the middle of the sentence"],
      change: "Give it a short whole title.",
      plain: "A point under Comes later is cut off in the middle of a sentence.",
      part: { kind: "ef" },
    });
  }
  return found;
}

function personal(plan: ConsistencyPlan): Finding[] {
  const none = plan.decisions.find((item) => item.value.trim() === "no_personal_data");
  if (none === undefined) return [];
  const stored = plan.entities.flatMap((entity) =>
    personColumns(entity.table, entity.columns).map((column) => `${entity.table}.${column}`),
  );
  if (stored.length === 0) return [];
  return [
    {
      check: "l",
      trust: "block",
      place: "DECISIONS.md and the tables",
      sides: ['A decision says the app keeps "no personal data"', `it stores ${stored.join(", ")}`],
      change: "The decision has to say which details about people are kept.",
      plain: `The decisions say no details about people are kept, but the app stores ${stored.map((one) => one.slice(one.indexOf(".") + 1).replace(/_/g, " ")).join(", ")}.`,
      part: { kind: "ef" },
    },
  ];
}

const AGAIN = /\b(?:twice|double[- ]?(?:tap|press|click|submit)\w*|(?:tap|press|click|submit|send)\w* (?:it |the button )?again|a second time)\b/i;
const SEVERAL = /\b(?:two|2) (?:identical |separate |new )*(\w+?)s\b|\b(?:is|are) (?:added|created|saved|placed) twice\b/i;
const ONE = /\b(?:one|1|a single|only one) (\w+?)(?: is (?:created|saved|placed|added)| per\b| row\b|,| and\b|\.|$)|\breturns? the first (\w+)/i;
const UNREACHABLE = /\b(?:no task (?:makes|lets) [^.]{0,60}reach(?:able)?|(?:other devices|other people|others) (?:cannot|can't|can not) (?:reach|open|use))\b/i;
const REACHABLE = /\b(?:local network|same network|same wi-?fi)\b/i;

function cases(plan: ConsistencyPlan): Finding[] {
  const found: Finding[] = [];
  const product = plan.product;
  if (product === undefined) return found;
  const design = [
    ...plan.risks.map((risk) => `${risk.text} ${risk.mitigation}`),
    ...plan.flows.flatMap((flow) => flow.failureModes.map((mode) => `${flow.title}: ${mode}`)),
    ...plan.contracts.flatMap((contract) => contract.statuses.map((one) => `${contract.route} ${contract.text} ${one.when}`)),
  ];
  for (const capability of product.capabilities) {
    for (const item of capability.failure_cases) {
      const several = SEVERAL.exec(item.sees);
      if (!AGAIN.test(`${item.goes_wrong} ${item.sees}`) || several === null) continue;
      const thing = (several[1] ?? contentWords(capability.title).at(-1) ?? "").toLowerCase();
      const rule = design.find((line) => {
        const one = ONE.exec(line);
        return one !== null && (one[1] ?? one[2] ?? "").toLowerCase().startsWith(thing) && (AGAIN.test(line) || /\b(?:retry|repeat|same)\b/i.test(line));
      });
      if (rule === undefined) continue;
      found.push({
        check: "m",
        // Both sides are sentences, so it starts no repair.
        trust: "warn",
        place: `${capability.title}: ${item.goes_wrong}`,
        sides: [`The product plan says ${quote(item.sees)}`, `the design says ${quote(rule)}`],
        change: "The case in the product plan has to say what the design does.",
        plain: `For the case that ${item.goes_wrong}, the plan says two different things: "${item.sees}" and "${rule.replace(/^[^:]*: /, "")}".`,
        part: { kind: "product" },
      });
    }
  }
  if (REACHABLE.test(plan.operations)) {
    for (const capability of product.capabilities) {
      const claim = UNREACHABLE.exec(`${capability.title}. ${capability.story}`);
      if (claim === null) continue;
      found.push({
        check: "m",
        // Both sides are sentences, so it starts no repair.
        trust: "warn",
        place: `"Comes later" in PRODUCT.md`,
        sides: [`It says ${quote(claim[0])}`, `the design says ${quote(plan.operations.match(/[^.]*(?:local network|same network|same wi-?fi)[^.]*/i)![0])}`],
        change: "Take the item out, or change how the app is run.",
        plain: "The plan says other devices cannot reach the app, but it is set up so that they can.",
        part: { kind: "product" },
      });
    }
  }
  return found;
}

export function checkWords(plan: ConsistencyPlan): Finding[] {
  return [...risks(plan), ...innerNames(plan), ...personal(plan), ...cases(plan)];
}
