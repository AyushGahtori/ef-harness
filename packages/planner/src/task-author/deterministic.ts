import { TASK_TEST_FILE, testFileOf } from "../feature-plan/task-tests.js";
import type { AuthorContract, AuthorEntity, TaskContextPacket } from "./context-packet.js";
import {
  TASK_DETAIL_LIMITS,
  TASK_DETAIL_SCHEMA,
  type EdgeCaseItem,
  type ExportItem,
  type HandoffItem,
  type InvariantItem,
  type ScopeStep,
  type TaskDetail,
} from "./schema.js";

const NEGATIVE = /negative|boundary|invalid|adversarial|reject|missing|unauthori[sz]ed|forbidden|empty|expired|duplicate/i;

function isConcrete(path: string): boolean {
  return !path.includes("*") && /\.[A-Za-z0-9]+$/.test(path);
}

function base(path: string): string {
  return path.split("/").pop() ?? path;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "task";
}

function route(contract: AuthorContract): string {
  const bare = contract.route.replace(/^(?:GET|POST|PUT|PATCH|DELETE)\s+/i, "");
  return `${contract.method ?? (/^(GET|POST|PUT|PATCH|DELETE)\s/i.exec(contract.route)?.[1] ?? "GET").toUpperCase()} ${bare}`.trim();
}

function ownedFiles(packet: TaskContextPacket["task"]): string[] {
  // The test file is not code to build from: it has its own step.
  const own = [...packet.task.files, ...packet.task.writeScope].filter((file) => isConcrete(file) && !TASK_TEST_FILE.test(file));
  const unique = [...new Set(own)];
  if (unique.length > 0) return unique;
  // A setup task owns folders: the made-up file goes into one of them, so that no step leaves the scope.
  const folder = packet.task.writeScope.find((entry) => entry.endsWith("/**") && !entry.startsWith("tests/"))?.slice(0, -3);
  return [`${folder ?? packet.featureRoot}/${slug(packet.task.id)}.ts`];
}

function statusLine(contract: AuthorContract): string {
  const statuses = contract.statuses ?? [];
  return statuses.length === 0 ? "" : ` Statuses: ${statuses.map((item) => `${String(item.code)}${item.errorCode === undefined ? "" : ` ${item.errorCode}`}`).join(", ")}.`;
}

function columnRules(entity: AuthorEntity): string {
  const parts = entity.columns.flatMap((column) => {
    const rules: string[] = [];
    if (column.unique === true) rules.push("unique");
    if (!column.nullable) rules.push("not null");
    if (column.enum !== undefined && column.enum.length > 0) rules.push(`one of ${column.enum.join("/")}`);
    if (column.references !== undefined) rules.push(`references ${column.references.table}(${column.references.column})`);
    return rules.length === 0 ? [] : [`${column.name} ${rules.join(", ")}`];
  });
  return parts.slice(0, 5).join("; ");
}

function steps(packet: TaskContextPacket): ScopeStep[] {
  const { task } = packet.task;
  const files = ownedFiles(packet.task);
  const out: ScopeStep[] = [];
  const add = (title: string, file: string, detail: string): void => {
    if (out.length >= TASK_DETAIL_LIMITS.steps.max) return;
    out.push({ title, file, detail });
  };

  if (task.seedSteps.length > 0) {
    // Phase 0 recipes and the completion task come with their own steps; keep them in order.
    for (const seed of task.seedSteps) {
      const file = task.expectedOutputs.find((output) => seed.includes(output) || seed.includes(base(output))) ?? files[0] ?? "";
      add(seed.length > 70 ? `${seed.slice(0, 67).trimEnd()}` : seed, file, seed);
    }
  }
  for (const [index, file] of files.slice(0, 4).entries()) {
    const behavior = task.behaviors[index] ?? task.goal;
    add(`Write ${base(file)}`, file, `Implement ${behavior}. Keep everything this file exports inside ${packet.task.featureRoot}.`);
  }
  const tests = testFileOf(task.writeScope);
  const database = packet.task.entities.length > 0 ? ' Open the database with openDatabase(":memory:") from src/db/database.ts and pass it in.' : "";
  if (tests !== null) add(`Test ${task.id}`, tests, `One node:test test (with node:assert) for each edge case below, all in ${tests}.${database}`);
  for (const behavior of task.behaviors.slice(files.slice(0, 4).length)) {
    add(`Cover behavior: ${behavior.slice(0, 60)}`, files[0] ?? "", `Make this behavior hold in ${files[0] ?? "the owned file"}: ${behavior}`);
  }
  for (const contract of packet.task.contracts) {
    const verb = contract.role === "produces" ? "Serve" : contract.role === "consumes" ? "Call" : "Exercise";
    add(
      `${verb} ${route(contract)}`,
      files[0] ?? "",
      `${verb} ${route(contract)} as contract ${contract.id} states.${contract.requestType === undefined ? "" : ` Request ${contract.requestType}.`}${contract.responseType === undefined ? "" : ` Response ${contract.responseType}.`}${statusLine(contract)}`,
    );
  }
  for (const entity of packet.task.entities) {
    const rules = columnRules(entity);
    add(
      `Persist ${entity.table}`,
      files[0] ?? "",
      `Read and write the ${entity.table} table (${entity.id}) with its ${entity.columns.length} columns${rules === "" ? "" : `: ${rules}`}.${entity.appendOnly === true ? " Rows are append-only." : ""}`,
    );
  }
  for (const flow of packet.feature.flows) {
    if (task.type !== "completion") break;
    add(`Walk flow ${flow.title}`, files[0] ?? "", flow.steps.map((step) => `${step.actor}: ${step.action}`).join("; "));
  }
  for (const check of task.checks) {
    add(`Make ${check.id} pass`, files[files.length - 1] ?? "", `${check.kind} check ${check.id} calls ${check.entryPoint} with ${check.input} and expects ${check.expected}.`);
  }
  // Pad to the minimum from facts the task already has, one distinct item each.
  const fillers: ScopeStep[] = [
    { title: `Export the ${task.id} public surface`, file: files[0] ?? "", detail: `Export only ${task.exports.length > 0 ? task.exports.join(", ") : `what ${packet.task.downstream.length > 0 ? "later tasks import" : "the feature entry needs"}`} from ${files[0] ?? "the owned file"}; keep helpers private.` },
    { title: `Check ${task.id} against its write scope`, file: files[files.length - 1] ?? "", detail: `Confirm every file this task changes is listed under Owned Write Scope (${files.join(", ")}) and nothing else.` },
    { title: `Record the ${task.id} handoff`, file: files[0] ?? "", detail: `List the exported names and any open questions in the task handoff note so ${packet.task.downstream.length > 0 ? "downstream tasks" : "the reviewer"} can rely on them.` },
    { title: `Run the ${task.id} checks locally`, file: files[files.length - 1] ?? "", detail: `Run ${task.checks.length > 0 ? task.checks.map((check) => check.id).join(", ") : "the task's own tests"} and fix failures before committing.` },
    { title: `Type-check ${slug(task.featureId)} changes`, file: files[0] ?? "", detail: `Run the type checker over ${files[0] ?? "the owned file"} and its imports; no new any or ignore comments.` },
  ];
  for (const filler of fillers) {
    if (out.length >= TASK_DETAIL_LIMITS.steps.min) break;
    add(filler.title, filler.file, filler.detail);
  }
  return out;
}

function edgeCases(packet: TaskContextPacket): EdgeCaseItem[] {
  const { task } = packet.task;
  const where = `\`${base(ownedFiles(packet.task)[0] ?? task.id)}\``;
  const out: EdgeCaseItem[] = [];
  const add = (item: EdgeCaseItem): void => {
    if (out.length < TASK_DETAIL_LIMITS.edgeCases.max) out.push(item);
  };
  for (const contract of packet.task.contracts) {
    for (const status of contract.statuses ?? []) {
      add({
        case: `${route(contract)} answers ${String(status.code)}${status.errorCode === undefined ? "" : ` ${status.errorCode}`} when ${status.when}`,
        handling: `Return status ${String(status.code)}${status.errorCode === undefined ? "" : ` with error code \`${status.errorCode}\``} through the shared error envelope and write nothing else; handled in ${where}.`,
      });
    }
  }
  for (const entity of packet.task.entities) {
    for (const column of entity.columns) {
      if (column.unique === true) {
        add({ case: `A second \`${entity.table}\` row repeats \`${column.name}\``, handling: `The UNIQUE constraint on \`${entity.table}.${column.name}\` rejects it; surface a conflict from ${where}, never overwrite the first row.` });
      }
      if (column.enum !== undefined && column.enum.length > 0) {
        add({ case: `\`${entity.table}.${column.name}\` receives a value outside ${column.enum.join(", ")}`, handling: `The CHECK constraint refuses the write; validate against the same list in ${where} before the insert.` });
      }
      if (column.references !== undefined) {
        add({ case: `\`${entity.table}.${column.name}\` points at a \`${column.references.table}\` row that does not exist`, handling: `The FOREIGN KEY on \`${column.references.table}(${column.references.column})\` fails the write; look the parent up first and return a not-found error from ${where}.` });
      }
    }
    if (entity.appendOnly === true) {
      add({ case: `Code tries to update or delete a \`${entity.table}\` row`, handling: `\`${entity.table}\` is append-only: write a new row that corrects the old one and never issue UPDATE or DELETE from ${where}.` });
    }
    if (entity.stateMachine !== undefined) {
      const allowed = entity.stateMachine.transitions.map((item) => `${item.from} to ${item.to}`).join(", ");
      add({ case: `\`${entity.table}.${entity.stateMachine.column}\` is asked to move along a path that is not listed (${allowed})`, handling: `Refuse the transition with a conflict error and leave the row unchanged in ${where}; only the listed transitions run.` });
    }
  }
  for (const check of task.checks) {
    if (!NEGATIVE.test(`${check.id} ${check.input}`)) continue;
    add({ case: `${check.input} (check \`${check.id}\`)`, handling: `Behave as the check expects: ${check.expected}. \`${check.assertion}\` must hold.` });
  }
  if (task.type === "completion") {
    for (const flow of packet.feature.flows) for (const mode of flow.failureModes ?? []) add({ case: `Flow ${flow.title}: ${mode}`, handling: `The journey ends on a visible error state with the shared envelope and no half-written rows.` });
  }
  const firstRoute = packet.task.contracts.find((contract) => contract.route !== "");
  const target = firstRoute === undefined ? (packet.task.entities[0]?.table ?? task.id) : route(firstRoute);
  const padding: EdgeCaseItem[] = [
    // A task without a route has no caller to sign in, so it gets a first-run case in its place.
    firstRoute === undefined
      ? { case: `${target} runs on an empty project or a second time in \`${task.id}\``, handling: `It succeeds both times and leaves the same files and rows; nothing is created twice.` }
      : { case: `The caller has no valid session when ${target} runs in \`${task.id}\``, handling: `Answer 401 through the shared error envelope (${packet.shared.errorEnvelope === "" ? "code, message, details" : packet.shared.errorEnvelope}) and change nothing.` },
    { case: `The request or input to ${target} is malformed or missing a required field in \`${task.id}\``, handling: `Answer 400 with the field name in the envelope details; no partial write reaches \`${packet.task.entities[0]?.table ?? "storage"}\`.` },
    { case: `${target} is retried after a timeout and runs twice in \`${task.id}\``, handling: `The second run must give the same result as the first: use the natural key or an idempotency key so no duplicate row appears.` },
    { case: `${task.id} receives an id that does not exist`, handling: `Answer 404 with a stable error code; never create the missing record as a side effect.` },
  ];
  for (const item of padding) {
    if (out.length >= TASK_DETAIL_LIMITS.edgeCases.min) break;
    add(item);
  }
  return out;
}

function invariants(packet: TaskContextPacket): InvariantItem[] {
  const { task } = packet.task;
  const owned = ownedFiles(packet.task);
  const where = `\`${base(owned[0] ?? task.id)}\``;
  const out: InvariantItem[] = [];
  const add = (item: InvariantItem): void => {
    if (out.length < TASK_DETAIL_LIMITS.invariants.max && !out.some((existing) => existing.name === item.name)) out.push(item);
  };
  for (const contract of packet.task.contracts.slice(0, 2)) {
    add({
      name: `Contract ${contract.id}`,
      rule: `${route(contract)} keeps the shape ${contract.responseType ?? contract.schema.split("\n")[0] ?? contract.id}; ${contract.role === "produces" ? "consumers rely on it, so do not rename or drop fields" : "this task reads it as published and never redefines it"} (see ${where}).`,
      source_id: contract.id,
    });
  }
  for (const entity of packet.task.entities.slice(0, 2)) {
    add({
      name: `Table ${entity.table}`,
      rule: `${entity.table} keeps its declared constraints${entity.appendOnly === true ? " and stays append-only" : ""}${entity.stateMachine === undefined ? "" : `, and ${entity.stateMachine.column} only moves along the listed transitions`}; ${entity.owner === task.featureId ? "this feature owns writes" : `${entity.owner} owns writes, this task only reads`} (see ${where}).`,
      source_id: entity.id,
    });
  }
  for (const rule of packet.task.rules.slice(0, 2)) {
    add({ name: `Rule ${rule.id}`, rule: `${rule.text} Applies to ${where} because ${task.id} touches ${task.touches.join(", ") || "this area"}.`, source_id: rule.id });
  }
  add({ name: "Feature root", rule: `Every file ${task.id} writes sits under ${packet.task.featureRoot} (or its test folder); nothing outside it changes.`, source_id: "arch:topology" });
  const requirement = task.requirementIds[0];
  if (requirement !== undefined) {
    add({ name: `Requirement ${requirement}`, rule: `${task.behaviors[0] ?? task.goal}`, source_id: requirement });
  }
  if (packet.shared.conventions.length > 0) {
    add({ name: "Shared conventions", rule: `${packet.shared.conventions.slice(0, 2).join(" ").slice(0, 280)} Applies to ${where}.`, source_id: "arch:conventions" });
  }
  add({ name: "Owned files only", rule: `Only ${owned.join(", ")} change in ${task.id}; another task owns every other file, so a needed change elsewhere goes in the handoff, not in this branch.`, source_id: "arch:topology" });
  return out;
}

function exportsOf(packet: TaskContextPacket): ExportItem[] {
  const file = ownedFiles(packet.task)[0] ?? "";
  const named = packet.task.task.exports.map((name) => ({ name, kind: "symbol", signature: `exported from ${file}` }));
  const produced = packet.task.contracts
    .filter((contract) => contract.role === "produces")
    .map((contract) => ({ name: contract.id, kind: "contract", signature: contract.responseType ?? route(contract) }));
  return [...named, ...produced];
}

function handoffs(packet: TaskContextPacket): HandoffItem[] {
  return packet.task.downstream.map((next) => {
    const names = packet.task.task.exports;
    const produced = packet.task.contracts.filter((contract) => contract.role === "produces").map((contract) => route(contract));
    const what =
      names.length > 0
        ? `receives ${names.join(", ")} from ${packet.task.task.title}`
        : produced.length > 0
          ? `can call ${produced.join(", ")} once ${packet.task.task.title} lands`
          : `builds on the files ${packet.task.task.title} adds under ${packet.task.featureRoot}`;
    return { task: next.id, what };
  });
}

function acceptance(packet: TaskContextPacket): string {
  const { task } = packet.task;
  if (task.checks.length > 0) {
    return `Done when ${task.checks.map((check) => check.id).join(", ")} pass: ${task.checks[0]?.expected ?? "the checks hold"}, and every owned file compiles under ${packet.task.featureRoot}.`;
  }
  return `Done when every step above is checked off, the owned files compile, and the behaviors named in ${task.title} hold.`;
}

/**
 * A setup task is written by EF's own code from its starter: it says what the starter holds. No edge case, export or
 * requirement is made up for it.
 */
function starterDetail(packet: TaskContextPacket): TaskDetail {
  const { task } = packet.task;
  const file = ownedFiles(packet.task)[0] ?? "";
  return {
    schema: TASK_DETAIL_SCHEMA,
    basis: "derived",
    scope_steps: task.seedSteps.map((seed) => {
      const named = task.expectedOutputs.find((output) => seed.includes(output));
      return { title: seed, file: named ?? file, detail: seed };
    }),
    edge_cases: [],
    invariants: [{ name: "Owned files only", rule: `Only the files of ${task.id} change.`, source_id: "arch:topology" }],
    exports: [],
    handoff_to: handoffs(packet),
    acceptance: "The files named here exist and EF's check of the whole starter passes.",
  };
}

/** The offline author: a valid `task-detail@1` from the packet alone, marked `basis: derived`. */
export function deterministicTaskDetail(packet: TaskContextPacket): TaskDetail {
  if (packet.task.task.type === "phase0" && packet.task.task.seedSteps.length > 0) return starterDetail(packet);
  return {
    schema: TASK_DETAIL_SCHEMA,
    basis: "derived",
    scope_steps: steps(packet),
    edge_cases: edgeCases(packet),
    invariants: invariants(packet),
    exports: exportsOf(packet),
    handoff_to: handoffs(packet),
    acceptance: acceptance(packet),
  };
}
