/** d) One form per name; g) only what is in the stack; i) dependencies and files; j) no edge case copied over tasks. */
import { byCode, needs, partOfTask, quote, taskText } from "./shared.js";
import type { ConsistencyPlan, Finding, PlanTask } from "./types.js";

/** `name(params): Result`, which is how a form is stated. A call has no result after it. */
const FORM = /\b([A-Za-z][A-Za-z0-9]*)\(((?:[^()]|\([^()]*\))*)\)\s*:\s*(?=[A-Z{]|boolean\b|void\b|string\b|number\b)/g;

interface Param {
  readonly name: string;
  readonly type: string;
}

function paramsOf(list: string): Param[] {
  const parts: string[] = [""];
  let depth = 0;
  for (const letter of list) {
    if ("{[(<".includes(letter)) depth += 1;
    else if ("}])>".includes(letter)) depth -= 1;
    if (depth === 0 && letter === ",") parts.push("");
    else parts[parts.length - 1] += letter;
  }
  return parts.flatMap((part) => {
    const colon = part.indexOf(":");
    const name = (colon < 0 ? part : part.slice(0, colon)).replace("?", "").trim();
    return name === "" ? [] : [{ name, type: colon < 0 ? "" : part.slice(colon + 1).replace(/\s+/g, "") }];
  });
}

/** `StatusInput` and `{status:string}` may well be one type: a name and its written-out shape are not two forms. */
const NAMED_TYPE = /^[A-Z]\w*(?:\[\])*$/;
const BUILT_IN = /^(?:Request|Response|String|Number|Boolean|Date)(?:\[\])*$/;
const alias = (type: string): boolean => NAMED_TYPE.test(type) && !BUILT_IN.test(type);
/** The field names of a written-out object, with or without their types. */
const keys = (type: string): string => paramsOf(type.replace(/^\{|\}(?:\[\])*$/g, "").replace(/;/g, ",")).map((one) => one.name).sort().join();
const sameType = (a: string, b: string): boolean => a === b || alias(a) || alias(b) || (a.startsWith("{") && b.startsWith("{") && keys(a) === keys(b));
const sameParams = (a: readonly Param[], b: readonly Param[]): boolean =>
  a.length === b.length && a.every((one, index) => (one.type !== "" && b[index]!.type !== "" ? sameType(one.type, b[index]!.type) : one.name === b[index]!.name));

const written = (name: string, params: readonly Param[]): string => `${name}(${params.map((one) => (one.type === "" ? one.name : `${one.name}: ${one.type}`)).join(", ")})`;

interface Stated {
  readonly params: Param[];
  readonly where: string;
  readonly task?: PlanTask;
}

function forms(plan: ConsistencyPlan): Finding[] {
  const exported = new Set(plan.tasks.flatMap((task) => [...task.exports, ...(task.detail?.exports ?? []).map((one) => one.name)]));
  const stated = new Map<string, Stated>();
  const found: Finding[] = [];
  const said = new Set<string>();
  const read = (text: string, where: string, task?: PlanTask): void => {
    for (const match of text.matchAll(FORM)) {
      const name = match[1]!;
      const params = paramsOf(match[2]!);
      const first = stated.get(name);
      if (first === undefined) {
        stated.set(name, { params, where, ...(task === undefined ? {} : { task }) });
        continue;
      }
      // Two files may each have a helper of their own with one name; a name one task exports is one thing.
      const owners = plan.tasks.filter((one) => one.type !== "feature_integration" && one.exports.includes(name)).length;
      if (first.task !== undefined && (!exported.has(name) || owners > 1)) continue;
      // A task that neither exports the name nor uses another's has a helper of its own with that name.
      const sharedUse = (one: PlanTask | undefined): boolean =>
        one === undefined || one.exports.includes(name) || (one.detail?.exports ?? []).some((item) => item.name === name) || one.consumes.some((use) => use.export === name);
      // What the shared rules state holds for every task.
      if (first.task !== undefined && (!sharedUse(task) || !sharedUse(first.task))) continue;
      if (sameParams(first.params, params) || said.has(name)) continue;
      said.add(name);
      const change = task ?? first.task;
      found.push({
        check: "d",
        trust: "block",
        place: `${name} (${first.where} and ${where})`,
        sides: [`${first.where} gives it the form ${written(name, first.params)}`, `${where} gives it ${written(name, params)}`],
        change: `Use one form in every file${first.task === undefined ? ": the shared rule's" : ""}.`,
        plain: `Two parts of the plan expect the same piece of code (${name}) to work in different ways.`,
        part: change === undefined ? { kind: "ef" } : partOfTask(change),
      });
    }
  };
  for (const rule of plan.sharedRules) read(rule, "the shared rules");
  for (const task of plan.tasks) {
    for (const one of task.detail?.exports ?? []) read(one.signature, task.id, task);
    for (const step of task.detail?.steps ?? []) read(step.detail, task.id, task);
  }
  return found;
}

function handlers(plan: ConsistencyPlan): Finding[] {
  if (!plan.sharedRules.some((rule) => /\bMETHOD\(request: Request/.test(rule))) return [];
  const served = new Set(plan.contracts.map((contract) => contract.id));
  const wrong = new Map<string, { task: PlanTask; form: string }[]>();
  for (const task of plan.tasks) {
    if (byCode(task) || !task.contractIds.some((id) => served.has(id))) continue;
    if (!task.writeScope.some((file) => /\/(?:handlers?|api|routes)\//.test(file))) continue;
    const exports = (task.detail?.exports ?? []).filter((one) => one.signature.includes("("));
    if (exports.length === 0 || exports.some((one) => /\(\s*\w+\s*:\s*Request\b|\b(?:GET|POST|PUT|PATCH|DELETE)\b/.test(one.signature))) continue;
    const handler = exports.find((one) => /^handle|status|Result|Response/.test(one.signature)) ?? exports[0]!;
    wrong.set(task.featureId, [...(wrong.get(task.featureId) ?? []), { task, form: handler.signature }]);
  }
  return [...wrong.values()].map((items) => ({
    check: "d",
    trust: "block",
    place: items.map((item) => item.task.id).join(", "),
    sides: ["The shared rules give every route handler the form METHOD(request: Request, context): Promise<Response>", `${items.length === 1 ? "this task has" : "these tasks have"} another, such as ${quote(items[0]!.form, 120)}`],
    change: "Each task has to export its handlers in the shared form, with its own logic behind them.",
    plain: "Parts of the server are planned in a different shape from the shared rules, so they may not fit together.",
    part: partOfTask(items[0]!.task),
  }));
}

/** Libraries a worker would have to install. One named in a task and not in the stack is a guess. */
const LIBRARIES = [
  "express", "fastify", "koa", "hono", "nestjs", "next.js", "nuxt", "svelte", "angular", "vue", "prisma", "drizzle", "sequelize", "typeorm", "mongoose", "mongodb", "postgresql", "postgres", "mysql", "redis",
  "zod", "yup", "joi", "bcrypt", "argon2", "jsonwebtoken", "passport", "tailwind", "bootstrap", "material-ui", "redux", "zustand", "react-router", "axios", "lodash", "date-fns", "moment", "dayjs", "better-sqlite3", "stripe", "nodemailer", "twilio", "socket.io",
];
const escaped = (word: string): string => word.replace(/[.+-]/g, "\\$&");
const COMMAND = String.raw`\b(?:npx|(?:npm|pnpm|yarn) (?:install|add|i|exec|dlx)(?: -[\w-]+)*) +`;
const QUOTE = "['\"`]";

/**
 * A tool or library counts only where it is written as code: an import or require, a package.json entry, a command, or
 * the name in backticks. A coffee called "Mocha" and "with express delivery" are neither.
 */
const asCode = (name: string): string =>
  [
    `(?:\\bfrom|\\bimport|\\brequire\\(|\\bimport\\()\\s*${QUOTE}${name}(?:/[\\w./-]+)?${QUOTE}`,
    `"${name}"\\s*:\\s*"[~^><=*]?\\d`,
    `${COMMAND}${name}(?![\\w-])`,
    `\`${name}\``,
  ].join("|");
const named = (library: string): RegExp => new RegExp(asCode(escaped(library)), "i");

/** A test runner is also named by its settings file, and Node's own by its module name or `node --test`. */
const RUNNERS: readonly (readonly [string, RegExp])[] = [
  ["vitest", new RegExp(`${asCode("vitest")}|\\bvitest\\.(?:config|workspace)\\.\\w+`, "i")],
  ["node:test", /\bnode:test\b|\bnode --test\b/i],
  ["jest", new RegExp(`${asCode("jest")}|\\bjest\\.config\\.\\w+`, "i")],
  ["mocha", new RegExp(`${asCode("mocha")}|\\.mocharc\\b`, "i")],
];

function stack(plan: ConsistencyPlan): Finding[] {
  if (plan.stack.length === 0) return [];
  const listed = plan.stack.join(" ").toLowerCase();
  const found: Finding[] = [];
  const said = new Set<string>();
  const runners = new Map<string, PlanTask>();
  for (const task of plan.tasks) {
    const text = [taskText(task), ...task.writeScope].join("\n");
    for (const [runner, pattern] of RUNNERS) if (pattern.test(text) && !runners.has(runner)) runners.set(runner, task);
    for (const library of LIBRARIES) {
      if (said.has(library) || listed.includes(library.replace(".js", ""))) continue;
      const match = named(library).exec(text);
      if (match === null || /\b(?:no|not|never|without|don't|instead of)\b[^.\n]{0,30}$/i.test(text.slice(0, match.index))) continue;
      said.add(library);
      found.push({
        check: "g",
        trust: "block",
        place: task.id,
        sides: [`The task says ${quote(match[0])}`, `the stack is ${plan.stack.join(", ")}`],
        change: "Use what the stack has, or add the library to the stack.",
        plain: `A step uses ${library}, which is not among the chosen tools.`,
        part: partOfTask(task),
      });
    }
  }
  if (runners.size > 1) {
    const [first, second] = [...runners];
    found.push({
      check: "g",
      trust: "block",
      place: `${first![1].id} and ${second![1].id}`,
      sides: [`${first![1].id} tests with ${first![0]}`, [...runners].slice(1).map(([runner, task]) => `${task.id} tests with ${runner}`).join(" and ")],
      change: "One test runner for the whole plan.",
      plain: "The plan uses two different test tools.",
      part: byCode(first![1]) || byCode(second![1]) ? { kind: "ef" } : partOfTask(second![1]),
    });
  }
  return found;
}

const prefixOf = (scope: string): string => scope.replace(/\/?\*.*$/, "");
const overlap = (a: string, b: string): boolean => a === b || (a.includes("*") && `${b}/`.startsWith(`${prefixOf(a)}/`)) || (b.includes("*") && `${a}/`.startsWith(`${prefixOf(b)}/`));

function order(plan: ConsistencyPlan): Finding[] {
  const found: Finding[] = [];
  const byId = new Map(plan.tasks.map((task) => [task.id, task] as const));
  for (const task of plan.tasks) {
    for (const use of task.consumes) {
      const owners = plan.tasks.filter((one) => one.featureId === use.feature && one.exports.includes(use.export));
      if (owners.length === 0 || owners.some((one) => one.id === task.id || needs(byId, task.id, one.id))) continue;
      found.push({
        check: "i",
        trust: "block",
        place: task.id,
        sides: [`It uses ${use.export}, which ${owners[0]!.id} makes`, `it does not wait for ${owners[0]!.id}`],
        change: "Add the dependency.",
        plain: "A step uses something before the step that builds it is finished.",
        part: partOfTask(task),
      });
    }
  }
  plan.tasks.forEach((task, index) => {
    for (const other of plan.tasks.slice(index + 1)) {
      if (task.wave !== other.wave || needs(byId, task.id, other.id) || needs(byId, other.id, task.id)) continue;
      const file = task.writeScope.find((one) => other.writeScope.some((two) => overlap(one, two)));
      if (file === undefined) continue;
      found.push({
        check: "i",
        trust: "block",
        place: `${task.id} and ${other.id}`,
        sides: [`${task.id} writes ${file}`, `${other.id} writes it too, and neither waits for the other`],
        change: "Give the file to one task, or make one wait for the other.",
        plain: "Two steps that can run at the same time change the same file.",
        part: partOfTask(byCode(task) ? other : task),
      });
    }
  });
  return found;
}

function copied(plan: ConsistencyPlan): Finding[] {
  const groups = new Map<string, { tasks: PlanTask[]; text: string; template: boolean }>();
  for (const task of plan.tasks) {
    for (const item of task.detail?.edgeCases ?? []) {
      const whole = `${item.case}: ${item.handling}`;
      // A sentence with the task's own name filled in is a template.
      const key = whole.split(task.id).join("@").replace(/`@`/g, "@").toLowerCase();
      const group = groups.get(key) ?? { tasks: [], text: whole, template: whole.includes(task.id) };
      if (!group.tasks.includes(task)) group.tasks.push(task);
      groups.set(key, group);
    }
  }
  const repeated = [...groups.values()].filter((group) => group.tasks.length >= 3);
  if (repeated.length === 0) return [];
  const finding = (template: boolean): Finding[] => {
    const mine = repeated.filter((group) => group.template === template);
    if (mine.length === 0) return [];
    const tasks = [...new Set(mine.flatMap((group) => group.tasks))];
    return [
      {
        check: "j",
        trust: template ? "block" : "warn",
        place: tasks.map((task) => task.id).join(", "),
        sides: [`${String(tasks.length)} tasks carry the same edge cases, such as ${quote(mine.at(-1)!.text)}`, "a case that fits every task says nothing about any of them"],
        change: "Give each task only the cases that can happen to what it builds.",
        plain: "Several tasks carry the same general cases, which say nothing about any of them.",
        // EF's own template, when its own tasks carry it too.
        part: tasks.some(byCode) ? { kind: "ef" } : partOfTask(tasks[0]!),
      },
    ];
  };
  return [...finding(true), ...finding(false)];
}

export function checkCode(plan: ConsistencyPlan): Finding[] {
  return [...forms(plan), ...handlers(plan), ...stack(plan), ...order(plan), ...copied(plan)];
}
