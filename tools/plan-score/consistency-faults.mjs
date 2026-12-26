#!/usr/bin/env node
// Measures the check for contradictions (packages/planner/src/plan-consistency): breaks plans on purpose, by code, and
// counts what is found. Build the planner first.
//
//   node tools/plan-score/consistency-faults.mjs [--write]
//
// --write replaces consistency-numbers.md with the numbers of this run.
import fs from "node:fs";

import { findInconsistencies, findingText } from "../../packages/planner/dist/index.js";

const fixture = (name) => fs.readFileSync(new URL(`../../packages/planner/tests/plan-consistency/fixtures/${name}.json`, import.meta.url), "utf8");
const PLANS = [
  ["correct plan (made for the test)", fixture("good-plan")],
  ["bakery plan with 19 known faults", fixture("bakery-faults")],
];
const PER_KIND = 4;

const ACTION = /\brole=(?:button|link|checkbox|radio)\b/;
const jsonOf = (input) => {
  try {
    const value = JSON.parse(input.slice(Math.max(0, input.indexOf("{"))));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};
const checks = (plan, want) => plan.tasks.flatMap((task, t) => task.checks.flatMap((check, c) => (want(check, task) ? [(p) => [p.tasks[t].checks[c], p.tasks[t]]] : [])));
const featureTasks = (plan) => plan.tasks.flatMap((task, index) => (task.type === "phase0" || task.type === "completion" ? [] : [[task, index]]));
const addStep = (task, detail) => {
  task.detail ??= { steps: [], edgeCases: [], invariants: [], exports: [], acceptance: "" };
  task.detail.steps.push({ file: task.writeScope[0] ?? "", title: "Added", detail });
};

/** Each kind: the check that should notice, and one way to break the plan per place it can be done. */
const KINDS = [
  ["a", "a check that only asks for the main area", (plan) => checks(plan, (c) => c.kind === "ui" && !/'main'/.test(c.assertion)).map((at) => (p) => (at(p)[0].assertion = "expect(page.getByRole('main')).toBeVisible()"))],
  ["a", "a promised case no journey names", (plan) => (plan.product?.capabilities ?? []).filter((c) => c.priority === "must" && plan.features.some((f) => f.proves?.some((r) => r.startsWith(`${c.id}#`)))).map((c) => (p) => p.features.forEach((f) => (f.proves = f.proves?.filter((r) => !r.startsWith(`${c.id}#`)))))],
  ["b", "a user list that names the wrong feature", (plan) => plan.contracts.flatMap((c, i) => (plan.screens.some((s) => s.calls.includes(c.id) && s.owner) ? [(p) => (p.contracts[i].consumers = ["F-nobody"])] : []))],
  ["b", "a status the address does not have", (plan) => checks(plan, (c) => /^(GET|POST|PUT|PATCH|DELETE) /.test(c.entryPoint) && /^\s*"?2\d\d/.test(c.expected)).map((at) => (p) => (at(p)[0].expected = "206"))],
  ["b", "no limit in one place, a limit in another", (plan) => plan.contracts.flatMap((contract, i) => {
    const serving = featureTasks(plan).find(([task]) => task.contractIds.includes(contract.id) && task.featureId === contract.producer && task.writeScope.every((f) => !f.endsWith(".tsx")));
    return serving ? [(p) => ((p.contracts[i].text += " with no cut"), addStep(p.tasks[serving[1]], "At most 50 rows are read."))] : [];
  })],
  ["c", "an example without a required field", (plan) => checks(plan, (c) => /^(POST|PUT|PATCH) /.test(c.entryPoint) && /^\s*"?2\d\d/.test(c.expected) && Object.keys(jsonOf(c.input) ?? {}).length > 0).map((at) => (p) => {
    const [check] = at(p);
    const body = jsonOf(check.input);
    delete body[Object.keys(body)[0]];
    check.input = JSON.stringify(body);
  })],
  ["c", "an example with a field the address does not have", (plan) => checks(plan, (c) => /^(POST|PUT|PATCH) /.test(c.entryPoint) && /^\s*"?2\d\d/.test(c.expected) && jsonOf(c.input) !== null).map((at) => (p) => (at(p)[0].input = JSON.stringify({ ...jsonOf(at(p)[0].input), extraField: 1 })))],
  ["d", "a second form of one function", (plan) => featureTasks(plan).filter(([task]) => task.detail?.exports.some((e) => /\(\s*\w+:/.test(e.signature) && /\)\s*:/.test(e.signature))).map(([, i]) => (p) => {
    const task = p.tasks[i];
    const one = task.detail.exports.find((e) => /\(\s*\w+:/.test(e.signature) && /\)\s*:/.test(e.signature));
    addStep(task, one.signature.replace("(", "(extra: number, "));
  })],
  ["d", "a handler not in the shared form", (plan) => featureTasks(plan).filter(([task]) => task.writeScope.some((f) => /\/handlers?\//.test(f)) && task.contractIds.length > 0 && task.detail?.exports.some((e) => /Request\b/.test(e.signature))).map(([, i]) => (p) => (p.tasks[i].detail.exports = [{ name: "serve", signature: "serve(db: DatabaseSync, input: Input): HandlerResult" }]))],
  ["e", "a change behind the sign-in with no rule", (plan) => plan.contracts.flatMap((c, i) => {
    const screens = plan.screens.filter((s) => s.calls.includes(c.id));
    return c.method !== "GET" && screens.length > 0 && screens.every((s) => s.signedIn) && !/session|password|setup|sign/i.test(c.route)
      ? [(p) => ((p.contracts[i].statuses = p.contracts[i].statuses.filter((s) => s.code !== 401)), (p.contracts[i].text = "changes something"))] : [];
  })],
  ["e", "a table that records no sign-in rule", (plan) => plan.documents.slice(0, 1).map(() => (p) => (p.documents[0].text += "\n| DELETE | /api/x | F-x | not recorded |\n"))],
  ["f", "a promised test that no task has", (plan) => plan.risks.map((_, i) => (p) => (p.risks[i].mitigation += "; a failover rehearsal is checked quarterly."))],
  ["f", "a promised test of a file no task has", (plan) => plan.risks.map((_, i) => (p) => (p.risks[i].mitigation += "; `tools/failover.mjs` is checked quarterly."))],
  ["g", "a second test runner", (plan) => featureTasks(plan).map(([, i]) => (p) => addStep(p.tasks[i], "Test it with jest."))],
  ["g", "a library that is not in the stack", (plan) => featureTasks(plan).map(([, i]) => (p) => addStep(p.tasks[i], "Check the body with zod."))],
  ["g", "a second test runner, written as a command", (plan) => featureTasks(plan).map(([, i]) => (p) => addStep(p.tasks[i], "Run npx jest."))],
  ["g", "a library that is not in the stack, imported", (plan) => featureTasks(plan).map(([, i]) => (p) => addStep(p.tasks[i], "import { z } from 'zod'"))],
  ["h", "two results of one action", (plan) => checks(plan, (c) => ACTION.test(c.entryPoint) && c.input !== "").map((at) => (p) => {
    const [check, task] = at(p);
    task.checks.push({ ...check, id: `${check.id}-again`, expected: '"Something else"', assertion: "expect(getByText('Something else')).toBeVisible()" });
  })],
  ["i", "a use without its dependency", (plan) => featureTasks(plan).filter(([task]) => task.consumes.some((u) => plan.tasks.some((o) => o.id !== task.id && o.featureId === u.feature && o.exports.includes(u.export)))).map(([, i]) => (p) => (p.tasks[i].dependsOn = []))],
  ["i", "one file written by two tasks of a wave", (plan) => featureTasks(plan).flatMap(([task, i]) => {
    const other = featureTasks(plan).find(([o]) => o.id !== task.id && o.wave === task.wave && !task.dependsOn.includes(o.id) && !o.dependsOn.includes(task.id) && task.dependsOn.length === 0 && o.dependsOn.length === 0);
    return other ? [(p) => p.tasks[i].writeScope.push(p.tasks[other[1]].writeScope[0])] : [];
  })],
  ["j", "one edge case copied over three tasks", (plan) => [0, 1, 2].filter((n) => featureTasks(plan).length >= n + 3).map((n) => (p) => featureTasks(p).slice(n, n + 3).forEach(([task]) => {
    addStep(task, "Added.");
    task.detail.edgeCases.push({ case: `${task.id} gets an unknown id`, handling: "Answer 404." });
  }))],
  ["k", "a title cut off in the middle", (plan) => (plan.product ? [(p) => p.product.capabilities.push({ id: "CAP-cut", title: "Something that was found while walking through ".repeat(4).slice(0, 120), actor: "", story: "", priority: "later", reason: "", basis: [], acceptance: [], failure_cases: [] })] : [])],
  ["l", "a phone number stored under no personal data", () => [(p) => (p.decisions.push({ id: "D-x", title: "privacy.class", value: "no_personal_data" }), p.entities.push({ table: "bookings", columns: ["customer_phone"] }))]],
  ["m", "two of a thing in the product plan, one in the design", (plan) => (plan.product?.capabilities ?? []).filter((c) => c.failure_cases.length > 0).slice(0, 2).map((c) => (p) => {
    p.product.capabilities.find((x) => x.id === c.id).failure_cases.push({ goes_wrong: "someone presses the button twice", sees: "two identical new bookings" });
    p.risks.push({ id: "risk:twice", text: "A double press books twice.", mitigation: "A repeated key returns the first booking; one booking is created.", owner: "" });
  })],
  ["m", "a later item says others cannot reach the app", (plan) => (plan.product ? [(p) => ((p.operations += ". Served on the local network."), p.product.capabilities.push({ id: "CAP-far", title: "Reach", actor: "", story: "Other devices cannot reach the app.", priority: "later", reason: "", basis: [], acceptance: [], failure_cases: [] }))] : [])],
];

const trusted = (plan) => findInconsistencies(plan).filter((one) => one.trust === "block");

const tally = new Map();
const rows = [];
for (const [name, text] of PLANS) {
  const before = findInconsistencies(JSON.parse(text));
  rows.push(`| ${name} | ${before.filter((one) => one.trust === "block").length} | ${before.filter((one) => one.trust === "warn").length} |`);
  const known = new Set(before.filter((one) => one.trust === "block").map(findingText));
  for (const [check, what, places] of KINDS) {
    const key = `| ${check} | ${what}`;
    const count = tally.get(key) ?? { planted: 0, found: 0 };
    for (const plant of places(JSON.parse(text)).slice(0, PER_KIND)) {
      const plan = JSON.parse(text);
      plant(plan);
      count.planted += 1;
      if (trusted(plan).some((one) => one.check === check && !known.has(findingText(one)))) count.found += 1;
    }
    tally.set(key, count);
  }
}

const all = [...tally.values()];
const planted = all.reduce((sum, one) => sum + one.planted, 0);
const found = all.reduce((sum, one) => sum + one.found, 0);
const table = [
  "# The check for contradictions, measured",
  "",
  "Written by `node tools/plan-score/consistency-faults.mjs --write`. A planted fault counts as found when a new finding of the right kind, one that may start a repair, appears.",
  "",
  `Found ${String(found)} of ${String(planted)} planted faults.`,
  "",
  "| check | planted fault | planted | found |",
  "| --- | --- | --- | --- |",
  ...[...tally].map(([key, one]) => `${key} | ${String(one.planted)} | ${String(one.found)} |`),
  "",
  "What each plan gets before anything is planted:",
  "",
  "| plan | findings that may start a repair | warnings |",
  "| --- | --- | --- |",
  ...rows,
  "",
  "A fault told only in sentences (a tool named in prose, a limit, a promise, two counts) is at most a warning since it starts no repair, and counts as not found here. These faults were written by the same hand as the checks, so the rate says the checks do what they claim on these forms. It does not say how many faults of a new plan are found.",
  "",
].join("\n");
process.stdout.write(table);
if (process.argv.includes("--write")) fs.writeFileSync(new URL("./consistency-numbers.md", import.meta.url), table);
