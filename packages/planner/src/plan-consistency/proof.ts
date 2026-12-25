/** a) Is what was promised ever looked at, and h) do two parts expect different results of one action? */
import { acceptanceProof, journeyGaps } from "../feature-plan/journey-coverage.js";
import { byCode, partOfTask, quote } from "./shared.js";
import type { ConsistencyPlan, Finding, Part, PlanCheck } from "./types.js";

/** Only that some part of the page is there: a page that does nothing shows it too. */
const PAGE_ONLY = /^expect\(\s*(?:page\.)?(?:getByRole\(\s*['"](?:main|body|banner|navigation)['"]\s*\)|locator\(\s*['"](?:body|main|#root)['"]\s*\))\s*\)\.(?:toBeVisible|toBeAttached)\(\s*\);?$/;
/** A button, a link or a box: something a person does, unlike the page itself. */
const ACTION = /\brole=(?:button|link|checkbox|menuitem|tab|switch|radio)\b|^(?:GET|POST|PUT|PATCH|DELETE)\s/i;
const WRITES = /^(POST|PUT|PATCH|DELETE)\s+\//i;
const STATUS_ONLY = /^\s*expect\(\s*res(?:ponse)?\.status(?:\(\))?\s*\)\.toBe\(\s*2\d\d\s*\)\s*;?\s*$/;

export function checkProof(plan: ConsistencyPlan): Finding[] {
  const found: Finding[] = [];
  for (const task of plan.tasks) {
    for (const check of task.checks) {
      if (PAGE_ONLY.test(check.assertion.trim())) {
        found.push({
          check: "a",
          trust: "block",
          place: `${task.id}, check ${check.id}`,
          sides: [`The check is meant to show ${quote(check.expected || check.input)}`, "it only asks whether part of the page is visible, which is also true when nothing works"],
          change: "The check has to look at what the action changes.",
          plain: "A final check only looks whether the page is there, so it would pass even if nothing worked.",
          part: partOfTask(task),
        });
      }
    }
  }

  const must = (plan.product?.capabilities ?? []).filter((item) => item.priority === "must" && item.acceptance.length > 0);
  // A plan written before journeys named what they show proves nothing and says nothing: not checked.
  if (plan.features.every((feature) => feature.proves === undefined)) return found;
  const proven = new Set(plan.features.flatMap((feature) => acceptanceProof(must, feature.proves ?? [], feature.journey).proven));
  for (const capability of must) {
    const open = capability.acceptance.flatMap((one, index) => (proven.has(`${capability.id}#${String(index + 1)}`) ? [] : [one]));
    if (open.length === 0) continue;
    const owner = plan.tasks.find((task) => !byCode(task) && task.delivers.includes(capability.id));
    const part: Part = owner === undefined ? { kind: "ef" } : partOfTask(owner);
    const text = [capability.story, ...capability.acceptance.map((one) => `${one.when}, then ${one.then}.`)].join(" ");
    const gaps = plan.features
      .filter((feature) => feature.proves?.some((ref) => ref.startsWith(`${capability.id}#`)))
      .map((feature) => journeyGaps([{ id: capability.id, title: capability.title, text }], feature.journey).filter((gap) => gap.behaviour !== "control"));
    const unshown = [...new Set(gaps.flat().map((gap) => gap.phrase))];
    found.push({
      check: "a",
      // A journey that names a case may still show it in a way the plan's own count does not see; one that names none has not.
      trust: plan.features.some((feature) => feature.proves?.some((ref) => ref.startsWith(`${capability.id}#`))) ? "warn" : "block",
      place: `${capability.title} (journey)`,
      sides: [
        `The product plan says it is done when ${quote(`${open[0]!.when}, then ${open[0]!.then}`)}`,
        `${String(open.length)} of its ${String(capability.acceptance.length)} such cases do not count as shown${unshown.length > 0 ? `: its journey does not show ${unshown.join(", ")}` : ": no journey names them"}`,
      ],
      change: `The journey of the feature has to do each of these and look at the result: ${open.map((one) => one.then).join("; ").slice(0, 300)}.`,
      plain: `Nothing tries out all of "${capability.title}", for example: ${open[0]!.then}.`,
      part,
    });
  }

  // A change that is only ever answered with a status, on a route no journey walks: it can answer well and do nothing.
  for (const task of plan.tasks) {
    for (const check of task.checks) {
      if (!WRITES.test(check.entryPoint) || !STATUS_ONLY.test(check.assertion)) continue;
      found.push({
        check: "a",
        trust: "warn",
        place: `${task.id}, check ${check.id}`,
        sides: [`${check.entryPoint} changes data`, "the check only reads the status, so it passes when nothing is saved"],
        change: "Read the data back after the change.",
        plain: "A check would pass even if the change it makes were never saved.",
        part: partOfTask(task),
      });
    }
  }
  return found;
}

const normal = (text: string): string => text.replace(/["'`\s]+/g, " ").trim().toLowerCase();
const bare = (text: string): string => text.replace(/^["']+|["']+$/g, "");

export function checkOneResult(plan: ConsistencyPlan): Finding[] {
  const all: { place: string; check: PlanCheck; part: Part }[] = [
    ...plan.features.flatMap((feature) =>
      feature.journeyCheck === undefined ? [] : [{ place: `the journey of ${feature.id}`, check: feature.journeyCheck, part: { kind: "feature", featureId: feature.id, taskId: "" } as Part }],
    ),
    ...plan.tasks.flatMap((task) => task.checks.map((check) => ({ place: task.id, check, part: partOfTask(task) }))),
  ];
  const found: Finding[] = [];
  const seen = new Map<string, (typeof all)[number]>();
  const said = new Set<string>();
  for (const one of all) {
    // A check without an input is a look at a page, not an action.
    const action = normal(one.check.input) === "" || !ACTION.test(one.check.entryPoint) ? `check ${one.check.id}` : `${normal(one.check.entryPoint)} with ${normal(one.check.input)}`;
    for (const key of [`check ${one.check.id}`, action]) {
      const first = seen.get(key);
      if (first === undefined) {
        seen.set(key, one);
        continue;
      }
      if (normal(first.check.expected) === normal(one.check.expected) && normal(first.check.assertion) === normal(one.check.assertion)) continue;
      // Two answers to one request can both be right: the same request again gets another status by design.
      if (first.check.kind === "api" && one.check.kind === "api" && first.check.id !== one.check.id) continue;
      if (normal(first.check.expected) === normal(one.check.expected)) continue;
      const mark = `${first.place} ${one.place} ${one.check.id}`;
      if (said.has(mark)) continue;
      said.add(mark);
      found.push({
        check: "h",
        trust: "block",
        place: `${one.check.entryPoint} (${first.place} and ${one.place})`,
        sides: [`${first.place} expects ${quote(bare(first.check.expected))}`, `${one.place} expects ${quote(bare(one.check.expected))} from the same action`],
        change: "Both have to expect what the app shows after this action.",
        plain: `Two checks expect different things after the same action: "${bare(first.check.expected)}" and "${bare(one.check.expected)}".`,
        part: first.part.kind === "feature" ? first.part : one.part,
      });
    }
  }
  return found;
}
