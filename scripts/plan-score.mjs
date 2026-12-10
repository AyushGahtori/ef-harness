#!/usr/bin/env node
// Scores a rendered plan folder against the ten checks in spec 16 section 3 and prints ten lines, then
// "Score: X/10". A check that cannot be evaluated from the inputs is FAIL with "cannot verify: <why>".
// Exit code is always 0: this is a report, not a gate.
//
// Usage: node --import tsx scripts/plan-score.mjs <plansFolder> <stateDbFolder>
//   plansFolder     a rendered pack (scripts/plan-render-loop.mjs output): ARCHITECTURE.md, schema.sql, tasks/, ...
//   stateDbFolder   a COPY of the project state folder (state.db, dev-checkpoints/); read only

import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { assembleGoldPlan } from "../packages/planner/src/views-export/gold-plans/assemble.ts";
import { checkPlanCompleteness } from "../packages/planner/src/graph-compiler/plan-completeness-gate.ts";
import { verifyMermaidSyntax } from "../packages/planner/src/system-arch/mermaid-syntax.ts";
import { findContradictions } from "../packages/planner/src/plan-quality/contradictions.ts";
import { readTaskFiles } from "../packages/planner/src/plan-quality/task-files.ts";
import { isNextStack } from "../packages/planner/src/stack-names.ts";
import { PHASE0_ROUTES } from "../packages/planner/src/master-plan/phase0-catalog.ts";
import { capabilitiesFromDecisions } from "../packages/planner/src/graph-compiler/capabilities.ts";
import { journeysFrom, runJourneys, unreachableBaseUrl } from "./plan-journeys.mjs";
import { loadGoldPlanInput } from "./plan-input.mjs";

const CHECK_NAMES = [
  "Clear idea",
  "Complete",
  "Consistent",
  "Buildable",
  "Safe data",
  "Full API",
  "Quality targets",
  "Risks and operations",
  "Real tests",
  "Readable",
];

const [plansArg, stateArg] = process.argv.slice(2);

function oneLine(text) {
  return String(text).replace(/\s+/g, " ").trim();
}

function pass(evidence) {
  return { pass: true, evidence: oneLine(evidence) };
}

function fail(evidence) {
  return { pass: false, evidence: oneLine(evidence) };
}

function cannot(why) {
  return { pass: false, evidence: `cannot verify: ${why}` };
}

function readText(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

/** Every file under dir as a slash path relative to dir. */
function walk(dir, rel = "") {
  if (!fs.existsSync(path.join(dir, rel))) return [];
  const out = [];
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(dir, next));
    else out.push(next);
  }
  return out;
}

/** Markdown the planner wrote, minus the task files and the task index (spec agreement). */
function proseDocs(plansDir) {
  return walk(plansDir).filter(
    (rel) => rel.endsWith(".md") && !rel.startsWith("tasks/") && rel !== "IMPLEMENTATION_TASKS.md",
  );
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The gate input, built from the assembled plan the same way the scratch fixture was (see d5-gate). */
function gateInputFrom(assembled, input) {
  const stackNames = Array.isArray(input.draft?.stack) ? input.draft.stack.map((item) => String(item.name)) : [];
  const framework = stackNames.find((name) => isNextStack([name])) ?? stackNames[0];
  const byId = new Map(assembled.tasks.map((task) => [task.id, task]));
  const routes = input.nodes
    .filter((node) => node.kind === "feature")
    .flatMap((node) =>
      (Array.isArray(node.fields.names) ? node.fields.names : [])
        .filter((name) => name.kind === "page_route" || name.kind === "http_route")
        .map((name) => ({ featureId: node.id, kind: name.kind, value: String(name.value) })),
    );
  return {
    framework,
    // G6 capabilities come from the settled decisions in state.db (see graph-compiler/capabilities.ts).
    capabilities: capabilitiesFromDecisions(input.nodes),
    // G7 and G8 read the same risks, quality targets and operations the scorecard checks 7 and 8 read.
    risks: assembled.risks.map((risk) => ({ id: risk.id, mitigation: risk.mitigation, ownerFeature: risk.ownerFeature })),
    qualityTargets: (assembled.architect?.qualityTargets ?? []).map((target) => ({ name: target.name, provedBy: target.provedBy })),
    ...(assembled.architect?.operations !== undefined ? { operations: assembled.architect.operations } : {}),
    contracts: assembled.contracts.map((contract) => ({ id: contract.id, producer: contract.producer })),
    routes,
    tasks: assembled.tasks.map((task) => ({
      id: task.id,
      number: task.number,
      title: task.title,
      featureId: task.featureId,
      writeScope: task.writeScope ?? [],
      contractIds: task.contractIds ?? [],
      dependsOn: task.dependsOn ?? [],
      exports: (task.detail?.exports ?? []).map((item) => item.name),
      consumedExports: (task.deps ?? []).flatMap((dep) => (byId.get(dep.id)?.detail?.exports ?? []).map((item) => item.name)),
      checks: (task.checks ?? []).map((check) => ({ id: check.id, entryPoint: check.entryPoint ?? "", expected: check.expected ?? "" })),
    })),
  };
}

async function main() {
  const plansDir = path.resolve(plansArg ?? "");
  const stateDir = path.resolve(stateArg ?? "");

  // Guard: read copies only, never the live project folder.
  if (/EFHarness-dev/i.test(plansDir) || /EFHarness-dev/i.test(stateDir)) {
    const refused = "refused: the path is the live EFHarness-dev folder; score a copy";
    return CHECK_NAMES.map(() => fail(`cannot verify: ${refused}`));
  }

  const archText = readText(path.join(plansDir, "ARCHITECTURE.md"));
  const schemaText = readText(path.join(plansDir, "schema.sql"));

  let loaded = null;
  let loadError = null;
  try {
    loaded = loadGoldPlanInput(stateDir, path.join(plansDir, "features"));
  } catch (error) {
    loadError = error?.message ?? String(error);
  }

  let assembled = null;
  let assembleError = null;
  if (loaded) {
    try {
      assembled = assembleGoldPlan(loaded.input);
    } catch (error) {
      assembleError = error?.message ?? String(error);
    }
  }

  let gateFailures = null;
  let gateError = null;
  if (assembled) {
    try {
      gateFailures = checkPlanCompleteness(gateInputFrom(assembled, loaded.input));
    } catch (error) {
      gateError = error?.message ?? String(error);
    }
  }
  const ruleCount = (rule) => (gateFailures ? gateFailures.filter((item) => item.rule === rule).length : 0);
  const stackNames = loaded && Array.isArray(loaded.input.draft?.stack) ? loaded.input.draft.stack.map((item) => String(item.name)) : [];
  const isNext = stackNames.some((name) => isNextStack([name]));
  const planTasks = assembled ? assembled.tasks : [];
  const contracts = assembled ? assembled.contracts : [];
  const architect = assembled ? assembled.architect : null;
  const nodeById = new Map(loaded ? loaded.input.nodes.map((node) => [node.id, node]) : []);
  const storedTaskCount = loaded ? loaded.input.nodes.filter((node) => node.kind === "task").length : 0;

  const checks = [];

  // 1. Clear idea: the first 40 lines say what it is, who it is for, the journeys and what is not in scope.
  if (!archText) {
    checks.push(cannot("ARCHITECTURE.md is missing"));
  } else {
    const head = archText.split("\n").slice(0, 40);
    const hasOverview = head.some((line, index) => line === "## Overview" && head.slice(index + 1).some((next) => next.trim().length > 0 && !next.startsWith("#")));
    const hasAudience = head.some((line) => /^(Audience|Users?|Personas?):/.test(line) || /\bAudience:/.test(line));
    const hasJourneys = head.includes("## Journeys");
    const hasScope = head.includes("## Not in scope");
    const missing = [
      !hasOverview && "what it is (## Overview)",
      !hasAudience && "users (Audience:/Users:)",
      !hasJourneys && "journeys (## Journeys)",
      !hasScope && "not in scope (## Not in scope)",
    ].filter(Boolean);
    checks.push(
      missing.length === 0
        ? pass("first 40 lines hold the overview, the users, the journeys and not in scope")
        : fail(`first 40 lines lack: ${missing.join(", ")}`),
    );
  }

  // 2. Complete: WP8 G1, G2, G6 find nothing. G6 needs a capability list, which state.db does not store.
  if (gateError || assembleError || loadError) {
    checks.push(cannot(loadError ?? assembleError ?? gateError));
  } else if (storedTaskCount === 0) {
    // assembleGoldPlan can add synthetic tasks; with no stored task node the gate would pass on nothing.
    checks.push(cannot("no task nodes in state.db"));
  } else {
    const g1 = ruleCount("G1");
    const g2 = ruleCount("G2");
    const g6 = ruleCount("G6");
    const capabilityCount = capabilitiesFromDecisions(loaded.input.nodes).length;
    const evidence = `G1 ${g1}, G2 ${g2}, G6 ${g6} (${capabilityCount} capabilities from settled decisions)`;
    checks.push(g1 === 0 && g2 === 0 && g6 === 0 ? pass(evidence) : fail(evidence));
  }

  // 3. Consistent: WP13 (findContradictions) finds nothing; tables and columns are in schema.sql; diagrams parse.
  {
    const problems = [];
    const tasksText = plansDir ? readTaskFiles(plansDir) : "";
    if (!tasksText) problems.push("no task files to check contradictions against");
    let issues = [];
    if (tasksText && assembled) {
      const facts = {
        contracts: contracts.map((contract) => ({
          id: contract.id,
          ...(contract.route ? { route: contract.method ? `${contract.method} ${contract.route}` : contract.route } : {}),
          ts: [contract.requestType, contract.responseType].filter(Boolean).join("\n"),
        })),
        appendOnly: [],
        phase0Routes: PHASE0_ROUTES,
      };
      issues = findContradictions(tasksText, facts);
      if (issues.length > 0) problems.push(`${issues.length} contradiction(s), first: ${issues[0].detail}`);
    }
    const entities = assembled ? assembled.entities : [];
    if (entities.length === 0) problems.push("no entities in state.db to compare with schema.sql");
    const tableMissing = [];
    const columnMissing = [];
    for (const entity of entities) {
      const block = schemaText ? schemaBlock(schemaText, entity.table) : null;
      if (block === null) {
        tableMissing.push(entity.table);
        continue;
      }
      for (const column of entity.columns) {
        if (!new RegExp(`[\\s"\`\\[(,]${escapeRegExp(column.name)}[\\s"\`\\])]`, "i").test(block)) columnMissing.push(`${entity.table}.${column.name}`);
      }
    }
    if (tableMissing.length) problems.push(`tables not in schema.sql: ${tableMissing.join(", ")}`);
    if (columnMissing.length) problems.push(`columns not in schema.sql: ${columnMissing.slice(0, 5).join(", ")}`);
    const diagramsDir = path.join(plansDir, "diagrams");
    let diagramCount = 0;
    for (const rel of walk(diagramsDir).filter((name) => name.endsWith(".mmd"))) {
      diagramCount += 1;
      const verdict = await verifyMermaidSyntax(fs.readFileSync(path.join(diagramsDir, rel), "utf8"));
      if (!verdict.ok) problems.push(`diagram ${rel} does not parse: ${verdict.message}`);
    }
    if (diagramCount === 0) problems.push("no diagrams to parse");
    checks.push(
      problems.length === 0
        ? pass(`0 contradictions in ${tasksText.split("\n").length} task lines; ${entities.length} tables and their columns are in schema.sql; ${diagramCount} diagrams parse`)
        : fail(problems.join("; ")),
    );
  }

  // 4. Buildable: G3 and G4 find nothing; every route file is under src/app (Next.js).
  if (gateError || !assembled) {
    checks.push(cannot(gateError ?? "gate did not run"));
  } else if (storedTaskCount === 0) {
    checks.push(cannot("no task nodes in state.db"));
  } else if (!isNext) {
    checks.push(cannot(`the src/app rule applies to Next.js; the stack is ${stackNames.join(", ") || "not recorded"}`));
  } else {
    const routeFiles = [
      ...new Set(planTasks.flatMap((task) => task.writeScope).filter((file) => /(^|\/)(page|route)\.(tsx|ts)$/.test(file))),
    ];
    const outside = routeFiles.filter((file) => !file.startsWith("src/app/"));
    const ok = ruleCount("G3") === 0 && ruleCount("G4") === 0 && outside.length === 0 && routeFiles.length > 0;
    const evidence = `G3 ${ruleCount("G3")}, G4 ${ruleCount("G4")}; ${routeFiles.length} route files, ${outside.length} outside src/app`;
    checks.push(ok ? pass(evidence) : fail(evidence + (routeFiles.length === 0 ? "; no route file is written by any task" : "")));
  }

  // 5. Safe data: schema.sql loads; every declared unique key and state list is in the loaded schema.
  if (!schemaText) {
    checks.push(fail("cannot verify: schema.sql is missing"));
  } else {
    const db = new DatabaseSync(":memory:");
    let loadErr = null;
    try {
      db.exec(schemaText);
    } catch (error) {
      loadErr = error?.message ?? String(error);
    }
    if (loadErr) {
      checks.push(fail(`schema.sql does not load: ${loadErr}`));
    } else {
      const entities = assembled ? assembled.entities : [];
      if (entities.length === 0) {
        checks.push(cannot("no entities in state.db, so no unique keys or state lists to check"));
      } else {
        let uniqueDeclared = 0;
        let uniqueMissing = 0;
        let stateDeclared = 0;
        let stateMissing = 0;
        for (const entity of entities) {
          const indexes = db.prepare(`PRAGMA index_list(${quoteIdent(entity.table)})`).all().filter((index) => Number(index.unique) === 1);
          const uniqueSets = indexes.map((index) =>
            db.prepare(`PRAGMA index_info(${quoteIdent(index.name)})`).all().map((column) => String(column.name)).sort().join(","),
          );
          const declared = [
            ...entity.columns.filter((column) => column.unique === true).map((column) => [column.name]),
            ...(entity.indexes ?? []).filter((index) => index.unique === true).map((index) => [...index.columns]),
            ...(entity.uniqueTogether ?? []).map((columns) => [...columns]),
          ];
          for (const columns of declared) {
            uniqueDeclared += 1;
            if (!uniqueSets.includes([...columns].sort().join(","))) uniqueMissing += 1;
          }
          if (entity.stateMachine) {
            const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(entity.table)?.sql ?? "";
            for (const state of entity.stateMachine.states) {
              stateDeclared += 1;
              if (!String(sql).includes(`'${String(state).replaceAll("'", "''")}'`)) stateMissing += 1;
            }
          }
        }
        const evidence = `schema.sql loads; ${uniqueDeclared - uniqueMissing}/${uniqueDeclared} unique keys present, ${stateDeclared - stateMissing}/${stateDeclared} state values in CHECK`;
        checks.push(uniqueMissing === 0 && stateMissing === 0 ? pass(evidence) : fail(evidence));
      }
    }
    db.close();
  }

  // 6. Full API: every screen's calls exist; every contract has request, response, errors and auth.
  {
    const screens = architect ? architect.screens : [];
    if (!architect) {
      checks.push(cannot("the plan could not be assembled"));
    } else if (screens.length === 0) {
      checks.push(fail("no screens recorded in state.db (the architect gave no screens: a new planning run is needed)"));
    } else {
      const ids = new Set(contracts.map((contract) => contract.id));
      const unresolved = screens.flatMap((screen) => screen.calls.filter((call) => !ids.has(call)).map((call) => `${screen.route} -> ${call}`));
      const incomplete = contracts.filter((contract) => {
        const node = nodeById.get(contract.id);
        const auth = node ? node.fields.auth_contract ?? node.fields.auth : undefined;
        return !(contract.requestType && contract.responseType && (contract.statuses ?? []).length > 0 && auth);
      });
      const evidence = `${screens.length} screens, ${unresolved.length} unresolved calls; ${contracts.length - incomplete.length}/${contracts.length} contracts have request, response, errors and auth`;
      checks.push(unresolved.length === 0 && incomplete.length === 0 && contracts.length > 0 ? pass(evidence) : fail(evidence + (unresolved.length ? `; first unresolved: ${unresolved[0]}` : "")));
    }
  }

  // 7. Quality targets: speed, load, security and backup, each with a number and a task or test.
  {
    const targets = architect ? architect.qualityTargets : [];
    if (!architect) {
      checks.push(cannot("the plan could not be assembled"));
    } else if (targets.length === 0) {
      checks.push(fail("no quality targets recorded in state.db (a new planning run is needed)"));
    } else {
      const categories = {
        speed: /latency|speed|response time|p9\d|\bms\b/i,
        load: /load|throughput|concurren|per second/i,
        security: /security|encrypt|secret|vulnerab|auth/i,
        backup: /backup|restore|disaster|recovery/i,
      };
      const missingCategories = Object.entries(categories)
        .filter(([, pattern]) => !targets.some((target) => pattern.test(`${target.name} ${target.value}`)))
        .map(([name]) => name);
      const unbacked = targets.filter((target) => !/\d/.test(target.value) || !/\b(task|test|check|ci)\b/i.test(target.provedBy));
      const evidence = `${targets.length} targets; ${missingCategories.length ? `missing ${missingCategories.join(", ")}` : "all four categories present"}; ${unbacked.length} without a number or a task/test`;
      checks.push(missingCategories.length === 0 && unbacked.length === 0 ? pass(evidence) : fail(evidence));
    }
  }

  // 8. Risks and operations: every mitigation has a task or test; the operations section is complete.
  {
    const risks = assembled ? assembled.risks : [];
    const ops = architect ? architect.operations : undefined;
    if (!assembled) {
      checks.push(cannot("the plan could not be assembled"));
    } else if (risks.length === 0) {
      checks.push(fail("no risks recorded in state.db (a new planning run is needed)"));
    } else {
      const unmitigated = risks.filter((risk) => !risk.mitigation || !/\b(task|test|check)\b/i.test(risk.mitigation));
      const opsComplete = Boolean(ops && ops.environments.length > 0 && ops.deploy && ops.logging && ops.backup && ops.rollback);
      // The same facts the gate enforces at plan time (G7 names a real task or test, G8 fills in operations).
      const g7 = ruleCount("G7");
      const g8 = ruleCount("G8");
      const evidence = `${risks.length} risks, ${unmitigated.length} without a mitigation that names a task or test; operations ${opsComplete ? "complete" : "incomplete or not recorded"}; G7 ${g7}, G8 ${g8}`;
      checks.push(unmitigated.length === 0 && opsComplete && g7 === 0 && g8 === 0 ? pass(evidence) : fail(evidence));
    }
  }

  // 9. Real tests: every check passes G5, and every journey script fails for a real reason with no app running.
  {
    if (gateError || !assembled) {
      checks.push(cannot(gateError ?? "the plan could not be assembled"));
    } else {
      const g5 = ruleCount("G5");
      const verdicts = runJourneys(journeysFrom(assembled.tasks), await unreachableBaseUrl());
      const runnable = verdicts.filter((verdict) => verdict.status !== "cannot_run");
      const cannotRun = verdicts.length - runnable.length;
      const notReal = runnable.filter((verdict) => verdict.status !== "real");
      const evidence = `${runnable.length - notReal.length}/${runnable.length} runnable journey scripts fail with a connection, assertion or Playwright message; ${cannotRun} module journeys cannot run here (no project); G5 ${g5}`;
      if (runnable.length === 0) {
        checks.push(fail(`no runnable journey scripts (${cannotRun} module journeys cannot run here); G5 ${g5}`));
      } else if (notReal.length > 0 || g5 > 0) {
        const first = notReal[0];
        const why = first ? `first not real: ${first.featureId} ${first.checkId}: ${first.reason}` : "";
        checks.push(fail(`${evidence}${why ? `; ${why}` : ""}`));
      } else {
        checks.push(pass(evidence));
      }
    }
  }

  // 10. Readable: no contract:/entity:/D- ids in prose outside tables, code and Sources; no file over 500 lines.
  {
    const idPattern = /\b(contract:[\w-]+|entity:[\w-]+|D-[\w-]+)/g;
    const hits = [];
    const long = [];
    for (const rel of proseDocs(plansDir)) {
      const lines = fs.readFileSync(path.join(plansDir, rel), "utf8").split("\n");
      if (lines.length > 500) long.push(`${rel} ${lines.length} lines`);
      let inFence = false;
      let inSources = false;
      lines.forEach((line, index) => {
        if (line.startsWith("```")) {
          inFence = !inFence;
          return;
        }
        if (inFence) return;
        if (/^## /.test(line)) inSources = line.trim() === "## Sources";
        if (inSources || line.trimStart().startsWith("|")) return;
        // Inline code spans are code under the rule, so an id inside backticks is not prose.
        const found = line.replace(/`[^`]*`/g, " ").match(idPattern);
        if (found) hits.push(`${rel}:${index + 1} ${found[0]}`);
      });
    }
    const evidence = `${hits.length} id(s) in prose (prose = outside tables, fenced code, inline code spans and the Sources section)${hits.length ? `, first ${hits[0]}` : ""}; ${long.length} file(s) over 500 lines${long.length ? ` (${long[0]})` : ""}`;
    checks.push(hits.length === 0 && long.length === 0 ? pass(evidence) : fail(evidence));
  }

  return checks;
}

/** The CREATE TABLE statement for table, or null when schema.sql does not create it. */
function schemaBlock(schemaText, table) {
  const pattern = new RegExp(`CREATE TABLE(?: IF NOT EXISTS)?\\s+["\`\\[]?${escapeRegExp(table)}["\`\\]]?\\s*\\(`, "i");
  const match = pattern.exec(schemaText);
  if (!match) return null;
  const end = schemaText.indexOf(");", match.index);
  return schemaText.slice(match.index, end === -1 ? undefined : end + 2);
}

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

let results;
try {
  results = await main();
} catch (error) {
  // A crash is a report too: every check fails with the reason.
  results = CHECK_NAMES.map(() => fail(`cannot verify: ${error?.message ?? error}`));
}

const lines = CHECK_NAMES.map((name, index) => {
  const check = results[index] ?? fail("cannot verify: no result");
  return `${index + 1}. ${name}: ${check.pass ? "PASS" : "FAIL"} — ${check.evidence}`;
});
const score = results.filter((item) => item && item.pass).length;
console.log(lines.join("\n"));
console.log(`Score: ${score}/10`);
process.exitCode = 0;
