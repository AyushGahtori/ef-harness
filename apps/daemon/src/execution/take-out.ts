/**
 * BuildCoordinator: a feature that was built and is no longer in the plan is taken out of the app at the next build.
 *
 * Its own files are those its tasks added and nobody else has touched or needs. What points at them is removed by code
 * where a whole line does nothing but that (an import, a route, a page, a menu entry); any other use goes to a coding
 * agent that may edit only those files. The result is kept only when nothing points at a removed file or page and the
 * remaining checks pass. Nothing you entered is deleted: database files and table definitions are never touched.
 */
import fs from "node:fs";
import path from "node:path";
import { bindKnowledgeGraph } from "@ef-harness/db";
import { featureJourneyTestPath, inVersionOne, isSharedRegistryFile, type GitWorkspace } from "@ef-harness/planner";
import { readProductPlan } from "../pipeline/product-plan-stage.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { git as runGit } from "./attempt-base.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import { randomHex, sqlAll, sqlRun, type PlannedTaskRow } from "./build-coordinator-support.js";
import { commandIn } from "./build-coordinator-verify.js";
import { failingCheck, finishMergeAttempt, recordMergeAttempt, runMergeWorker, snapshot } from "./merge-agent.js";
import { checkoutForChecks, typeErrors } from "./project-setup.js";

const REF = "refs/heads/harness/integration";
const DONE = new Set(["ACCEPTED", "MERGED_TO_FEATURE"]);
/** The version 1 items of the plan the app was last built from. */
const META_BUILT_ITEMS = "built_product_items";
const CODE = /\.(?:[cm]?[jt]sx?|html)$/i;
/** A file a person sees or the browser asks: another part that uses it shows the dropped feature. */
const SHOWN = /\.[jt]sx$|(?:page|screen|view|route|handler|api)/i;
const TRIES = 2;

export interface PlannedWork {
  readonly tasks: readonly { readonly featureId: string; readonly writeScope: readonly string[] }[];
}

/** The specifiers a file imports from, in any spelling. */
const SPECIFIERS = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|<script\b[^>]*\bsrc=)["']([^"']+)["']/g;

/** The repository file a specifier names, or null for a package or a file that is not there. */
function resolveImport(from: string, specifier: string, files: ReadonlySet<string>): string | null {
  const base = specifier.startsWith(".")
    ? path.posix.join(path.posix.dirname(from), specifier)
    : /^[@~]\//.test(specifier)
      ? `src/${specifier.slice(2)}`
      : specifier.startsWith("/")
        ? specifier.slice(1)
        : null;
  if (base === null) return null;
  const stem = base.replace(/\.[cm]?js$/, "");
  const endings = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", "/index.ts", "/index.tsx", "/index.js"];
  for (const candidate of [...endings.map((end) => `${base}${end}`), `${stem}.ts`, `${stem}.tsx`]) if (files.has(candidate)) return candidate;
  return null;
}

const imports = (file: string, text: string, files: ReadonlySet<string>): string[] =>
  [...text.matchAll(SPECIFIERS)].flatMap((match) => resolveImport(file, match[1]!, files) ?? []);

const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hasWord = (text: string, word: string): boolean => new RegExp(`(?<![\\w$.])${escapeRe(word)}(?![\\w$])`).test(text);
const pageLiterals = (text: string): string[] => [...text.matchAll(/["'`](#?\/[\w\-/:]+)["'`]/g)].map((match) => match[1]!);
const hasRoute = (text: string, route: string): boolean => ['"', "'", "`"].some((quote) => text.includes(`${quote}${route}${quote}`));

const balanced = (line: string): boolean => {
  const bare = line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "");
  return ["()", "[]", "{}"].every(([open, close]) => bare.split(open!).length === bare.split(close!).length);
};
/** One whole entry of a list, a table, a menu or a page: without it the lines around it still read. */
const ENTRY = /^(?:\{.*\},?|\[.*\],?|<(li|a|Link|NavLink|Route)\b.*<\/\1>,?|<[A-Z]\w*\b[^<>]*\/>|(["'`])[^"'`]*\2\s*:\s*[\w$.]+,?|[\w$]+,|if\s*\(.*\)\s*return\s+<[\w\s={}"'/]*\/>;)$/;

export interface Cut {
  readonly text: string;
  /** Every use of the removed files and pages is gone. */
  readonly clean: boolean;
  /** Page and server addresses the removed lines held. */
  readonly routes: readonly string[];
}

/** `text` without what points at `gone`, as far as whole lines allow it. */
export function cutReferences(file: string, text: string, gone: ReadonlySet<string>, files: ReadonlySet<string>, goneRoutes: ReadonlySet<string>): Cut {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const names = new Set<string>();
  const others = new Set<string>();
  let clean = true;
  const rest = text.replaceAll("\r\n", "\n").replace(/^[ \t]*(import|export)\b([^'";]*?)(?:\bfrom\s*)?["']([^"']+)["'];?[ \t]*(?:\n|$)/gm, (whole, kind: string, clause: string, specifier: string) => {
    const target = resolveImport(file, specifier, files);
    const bound = clause
      .replace(/^\s*type\s/, " ")
      .replace(/[{}]/g, ",")
      .split(",")
      .map((part) => part.trim().split(/\s+as\s+/).at(-1)!.trim())
      .filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
    if (target === null || !gone.has(target)) {
      for (const name of bound) others.add(name);
      return whole;
    }
    // Whoever imports from here may still ask for what was handed on.
    if (kind === "export") {
      clean = false;
      return whole;
    }
    for (const name of bound) names.add(name);
    return "";
  });
  const routes = new Set<string>();
  const uses = (line: string): boolean => [...names].some((name) => hasWord(line, name));
  const sure = (line: string): boolean => {
    const trimmed = line.trim();
    const onlyCall = [...names].some((name) => new RegExp(`^${escapeRe(name)}\\(.*\\);$`).test(trimmed));
    return (
      balanced(trimmed) &&
      (onlyCall || ENTRY.test(trimmed)) &&
      ![...others].some((name) => hasWord(trimmed, name)) &&
      [...trimmed.matchAll(/<([A-Z]\w*)/g)].every((match) => names.has(match[1]!) || /^(?:Route|Link|NavLink)$/.test(match[1]!))
    );
  };
  let lines = rest.split("\n").filter((line) => {
    if (!uses(line) || !sure(line)) return true;
    for (const route of pageLiterals(line)) routes.add(route);
    return false;
  });
  const dead = new Set([...goneRoutes, ...routes]);
  lines = lines.filter((line) => !([...dead].some((route) => hasRoute(line, route)) && sure(line)));
  const out = lines.join("\n");
  if (lines.some(uses) || [...dead].some((route) => hasRoute(out, route))) clean = false;
  // A dynamic import that stayed still names a removed file.
  if (imports(file, out, files).some((target) => gone.has(target))) clean = false;
  return { text: out.replaceAll("\n", newline), clean, routes: [...routes] };
}

interface Dropped {
  readonly id: string;
  readonly title: string;
}

/** For each file of the branch, the features whose tasks committed it; "" for a commit that is no task's. */
async function writers(repo: string): Promise<{ readonly added: Map<string, string>; readonly touched: Map<string, Set<string>> }> {
  const log = await runGit(repo, ["-c", "core.quotepath=off", "log", "--reverse", "--no-merges", "--no-renames", "--name-status", "--format=%x01%B%x02", REF]);
  const added = new Map<string, string>();
  const touched = new Map<string, Set<string>>();
  for (const commit of log.out.split("\u0001")) {
    const [message = "", changes = ""] = commit.split("\u0002");
    // Taking a feature out is not somebody else's work on its files.
    if (/^EF-Taken-Out: /m.test(message)) continue;
    const feature = /^EF-Feature: (.+)$/m.exec(message)?.[1]?.trim() ?? "";
    for (const line of changes.split("\n")) {
      const [status, file] = line.trim().split("\t");
      if (!file) continue;
      if (status === "A") added.set(file, feature);
      (touched.get(file) ?? touched.set(file, new Set()).get(file)!).add(feature);
    }
  }
  return { added, touched };
}

const covers = (scope: string, file: string): boolean => {
  const clean = scope.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/?\*.*$/, "");
  return clean === "" ? false : file === clean || file.startsWith(`${clean}/`);
};

/** True when a commit took something out: the caller then judges the new head, not an earlier one. */
export async function takeOutDroppedFeatures(self: BuildCoordinator, runtime: ActiveProjectRuntime, git: GitWorkspace, plan: PlannedWork): Promise<boolean> {
  const planned = new Set(plan.tasks.map((task) => task.featureId));
  if (planned.size === 0) return false;
  const items = (readProductPlan(runtime.stateDb)?.plan.capabilities ?? []).filter((item) => inVersionOne(item.priority)).map((item) => item.id);
  const before = self.parseJsonValue<string[] | null>(runtime.stateDb.getMeta(META_BUILT_ITEMS), null);
  const remember = (): void => runtime.stateDb.setMeta(META_BUILT_ITEMS, JSON.stringify(items));
  // Features regrouped under other names, with everything version 1 did still in it, take nothing out.
  if (before !== null && before.length > 0 && items.length > 0 && before.every((id) => items.includes(id))) {
    remember();
    return false;
  }
  const dropped = (sqlAll(runtime.stateDb, "SELECT id, title FROM nodes WHERE kind = 'feature' AND status IN ('superseded', 'retired')") as unknown as Dropped[]).filter((feature) => !planned.has(String(feature.id)));
  if (dropped.length === 0) {
    remember();
    return false;
  }
  const droppedIds = new Set(dropped.map((feature) => String(feature.id)));
  const base = git.head(REF);
  const tree = new Set((await runGit(git.repo, ["-c", "core.quotepath=off", "ls-tree", "-r", "--name-only", base])).out.split(/\r?\n/).filter(Boolean));
  const { added, touched } = await writers(git.repo);
  const scopes = plan.tasks.flatMap((task) => task.writeScope);
  const manifest = tree.has("package.json") ? (await runGit(git.repo, ["show", `${base}:package.json`])).out : "";
  const own = new Set(
    [...tree].filter(
      (file) =>
        droppedIds.has(added.get(file) ?? "") &&
        [...touched.get(file)!].every((feature) => droppedIds.has(feature)) &&
        !scopes.some((scope) => covers(scope, file)) &&
        // What you entered stays where it is, and so does what the database is made from.
        !/^db\/|\.sql$/i.test(file) &&
        !isSharedRegistryFile(file) &&
        !manifest.includes(file),
    ),
  );
  if (own.size === 0) {
    remember();
    return false;
  }
  const titles = [...new Set([...own].map((file) => dropped.find((feature) => String(feature.id) === added.get(file))!.title))];

  // The first setup wrote each feature's journey check; it goes with the feature.
  for (const feature of dropped) {
    const journey = featureJourneyTestPath(String(feature.id));
    if (tree.has(journey)) own.add(journey);
  }

  const slot = await git.checkout(base, `take-out-${randomHex(4)}`);
  const read = (file: string): string => fs.readFileSync(path.join(slot, ...file.split("/")), "utf8");
  const edits = new Map<string, Cut>();
  try {
    const rest = [...tree].filter((file) => !own.has(file) && CODE.test(file) && fs.existsSync(path.join(slot, ...file.split("/"))));
    // A plain helper that another part was written to use stays, with what it needs.
    for (let grew = true; grew; ) {
      grew = false;
      const users = [...tree].filter((file) => !own.has(file) && CODE.test(file) && fs.existsSync(path.join(slot, ...file.split("/"))));
      for (const file of users) {
        const author = added.get(file) ?? "";
        if (author === "" || isSharedRegistryFile(file)) continue;
        for (const target of imports(file, read(file), tree)) {
          if (own.has(target) && !SHOWN.test(target) && !/(?:^|\/)tests?\//.test(file)) {
            own.delete(target);
            rest.push(target);
            grew = true;
          }
        }
      }
    }
    if (own.size === 0) {
      remember();
      return false;
    }
    const routes = new Set<string>();
    for (const file of rest) {
      const text = read(file);
      if (!imports(file, text, tree).some((target) => own.has(target))) continue;
      const cut = cutReferences(file, text, own, tree, routes);
      for (const route of cut.routes) routes.add(route);
      edits.set(file, cut);
    }
    // A link to a removed page can stand in a file that imports none of it.
    for (const file of rest) {
      const text = edits.get(file)?.text ?? read(file);
      if (![...routes].some((route) => hasRoute(text, route))) continue;
      const cut = cutReferences(file, edits.has(file) ? read(file) : text, own, tree, routes);
      edits.set(file, cut);
    }

    for (const file of own) fs.rmSync(path.join(slot, ...file.split("/")), { force: true });
    const owner = self
      .loadWaveTasks(runtime.stateDb)
      .find((task) => DONE.has(task.state) && planned.has(task.featureId));
    const byHand = [...edits].filter(([, cut]) => !cut.clean).map(([file]) => file);
    for (const [file, cut] of edits) if (cut.clean) fs.writeFileSync(path.join(slot, ...file.split("/")), cut.text);

    const message = `chore: take out ${titles.join(", ")}\n\n${dropped.map((feature) => `EF-Taken-Out: ${String(feature.id)}`).join("\n")}`;
    const judged = async (): Promise<{ readonly sha: string; readonly problem: string }> => {
      const present = new Set([...tree].filter((file) => !own.has(file)));
      for (const file of rest) {
        const absolute = path.join(slot, ...file.split("/"));
        if (!fs.existsSync(absolute)) return { sha: "", problem: `${file} was removed` };
        const text = fs.readFileSync(absolute, "utf8");
        const left = imports(file, text, tree).find((target) => !present.has(target));
        if (left !== undefined) return { sha: "", problem: `${file} still imports ${left}` };
        const link = [...routes].find((route) => hasRoute(text, route));
        if (link !== undefined) return { sha: "", problem: `${file} still links to ${link}` };
      }
      const commit = await runGit(slot, ["commit-tree", await snapshot(slot), "-p", base, "-m", message]);
      if (commit.status !== 0) return { sha: "", problem: "the change could not be committed" };
      return { sha: commit.out, problem: await broken(self, runtime, git, commit.out, base, droppedIds) };
    };

    let result = { sha: "", problem: "" };
    if (byHand.length === 0) result = await judged();
    else if (owner === undefined) result = { sha: "", problem: "no finished part can hand the job to the AI" };
    else {
      const handedOver = await snapshot(slot);
      for (let attempt = 1; attempt <= TRIES && !self.paused && !self.stopped; attempt += 1) {
        if (attempt > 1) {
          // Reset any dirty or out-of-scope edits from the failed previous attempt before retrying.
          await runGit(slot, ["read-tree", "--reset", "-u", handedOver]);
          await runGit(slot, ["clean", "-fd"]);
        }
        const attemptId = `att-takeout-${randomHex(4)}`;
        recordMergeAttempt(self, runtime.stateDb, owner.taskId, attemptId, slot, base);
        try {
          await runMergeWorker(self, runtime, git, {
            owner,
            attemptId,
            slot,
            ours: base,
            brief: brief(titles, [...own], byHand, [...routes], result.problem),
            files: byHand,
            level: attempt === 1 ? "L2" : "L3",
            title: `Take out ${titles.join(", ")}`,
            handoffId: `takeout:${owner.featureId}`,
          });
          const touchedOutside = (await runGit(slot, ["diff", "--name-only", handedOver, await snapshot(slot)])).out.split(/\r?\n/).filter((file) => file !== "" && !byHand.includes(file));
          result = touchedOutside.length > 0 ? { sha: "", problem: `changed files outside the job: ${touchedOutside.join(", ")}` } : await judged();
        } catch (error) {
          result = { sha: "", problem: error instanceof Error ? error.message : String(error) };
        }
        finishMergeAttempt(self, runtime.stateDb, attemptId, result.problem);
        if (result.problem === "") break;
      }
    }
    if (result.sha === "" || result.problem !== "") {
      if (self.paused || self.stopped) return false;
      sqlRun(
        runtime.stateDb,
        `INSERT OR IGNORE INTO inbox_items(id, kind, subject, owner_role, priority, status, payload, created_at)
         VALUES (?, 'question', ?, 'developer', 80, 'open', ?, ?)`,
        [
          `inbox-takeout-${String(self.now())}`,
          `${titles.join(", ")} is out of the plan, but its code could not be taken out of the app safely, so it is still there. Say in chat what should go.`,
          JSON.stringify({ files: [...own], detail: result.problem }),
          self.now(),
        ],
      );
      self.emit([{ type: "build.task_debug", payload: { takeOutRefused: result.problem, features: titles } }]);
      return false;
    }
    const updated = await runGit(git.repo, ["update-ref", REF, result.sha, base]);
    if (updated.status !== 0) {
      self.emit([{ type: "build.task_debug", payload: { takeOutRefused: `could not advance ${REF}`, features: titles } }]);
      return false;
    }
    retire(runtime, droppedIds);
    remember();
    self.emit([{ type: "build.task_debug", payload: { takenOut: titles, removed: [...own], edited: [...edits.keys()], sha: result.sha } }]);
    return true;
  } finally {
    git.removeSlot(slot);
  }
}

/** Why the app without the feature is not acceptable: a type error, or a check of what remains. */
async function broken(self: BuildCoordinator, runtime: ActiveProjectRuntime, git: GitWorkspace, sha: string, base: string, dropped: ReadonlySet<string>): Promise<string> {
  const sandbox = await self.createCheckSandbox(runtime);
  const slot = await checkoutForChecks(self, runtime, git, sha, `take-out-check-${randomHex(4)}`);
  try {
    const typed = await typeErrors(slot, null, commandIn(sandbox, slot, `take-out-${randomHex(2)}`));
    if (typed !== "") return `the app no longer type checks:\n${typed.slice(0, 1_500)}`;
  } finally {
    git.removeSlot(slot);
  }
  const remaining: PlannedTaskRow[] = self.loadWaveTasks(runtime.stateDb).filter((task) => DONE.has(task.state) && !dropped.has(task.featureId));
  return failingCheck(self, runtime, git, remaining, "takeout", sha, base);
}

/** The tasks of what was taken out are no longer part of the plan; if the feature comes back, they are built again. */
function retire(runtime: ActiveProjectRuntime, features: ReadonlySet<string>): void {
  const graph = bindKnowledgeGraph(runtime.stateDb);
  const rows = sqlAll(runtime.stateDb, "SELECT id, json_extract(fields, '$.feature') AS feature FROM nodes WHERE kind = 'task' AND status = 'active'") as unknown as { id: string; feature: string }[];
  const nodes = rows.filter((row) => features.has(String(row.feature))).flatMap((row) => graph.getNode(String(row.id)) ?? []);
  if (nodes.length === 0) return;
  graph.commitChangeSet({
    origin: "planner",
    author: "take-out@1",
    summary: "tasks of a feature taken out of the app",
    nodes: nodes.map((node) => ({ op: "update" as const, id: node.id, class: "compatible" as const, title: node.title, text: node.text, fields: node.fields, status: "superseded" as const })),
  });
  for (const node of nodes) sqlRun(runtime.stateDb, "UPDATE task_runtime SET state = 'SUPERSEDED' WHERE task = ?", [node.id]);
}

function brief(titles: readonly string[], removed: readonly string[], files: readonly string[], routes: readonly string[], problem: string): string {
  return [
    `Take ${titles.join(", ")} out of the app. Its files are already deleted: ${removed.join(", ")}`,
    `Edit only these files: ${files.join(", ")}`,
    "Remove every import of a deleted file and everything that uses it: routes, pages, menu entries, links and the parts of a page that show it.",
    ...(routes.length > 0 ? [`These addresses no longer exist, so nothing may link to them: ${routes.join(", ")}`] : []),
    "Keep everything else as it is. Change no database table and delete no data.",
    ...(problem !== "" ? [`Your previous try was rejected: ${problem}`] : []),
    "When the files are right, submit.",
  ].join("\n");
}
