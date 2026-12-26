/**
 * Which planned files run in the browser, which on the server and which on both: told from where they stand, what their
 * exports take and what they build on. The pages of a Vite app must not reach a server file.
 */
import type { TaskDetail } from "./schema.js";

export type Side = "browser" | "server" | "shared";

interface Planned {
  readonly id: string;
  readonly writeScope: readonly string[];
  readonly dependsOn: readonly string[];
  readonly exports: readonly string[];
}

const CODE = /^src\/(?!.*\.(?:test|spec|d)\.)[^*]+\.[jt]sx?$/;
const BROWSER = /\/ui\/|\.[jt]sx$/;
const SERVER = /\/api\/|^src\/server\.ts$|^src\/db\/|\/index\.ts$|[-/](?:store|query|queries|repository|service|handlers?|server|db|database)\.ts$/;
const VERB = /^(?:GET|POST|PUT|PATCH|DELETE)$/;
const DOOR = /^src\/features\/[^/]+\/index\.ts$/;

export function fileSides(tasks: readonly Planned[], signatures: (taskId: string) => readonly string[] = () => []): Map<string, Side> {
  const out = new Map<string, Side>();
  const files = (task: Planned): string[] => task.writeScope.filter((file) => CODE.test(file));
  for (const task of tasks) {
    const takes = signatures(task.id).some((signature) => /\b(?:DatabaseSync|IncomingMessage)\b/.test(signature)) || task.exports.some((name) => VERB.test(name));
    for (const file of files(task)) out.set(file, BROWSER.test(file) ? "browser" : SERVER.test(file) || takes ? "server" : "shared");
  }
  const byId = new Map(tasks.map((task) => [task.id, task] as const));
  const server = (id: string): boolean => {
    const task = byId.get(id);
    return task !== undefined && files(task).some((file) => !DOOR.test(file) && out.get(file) === "server");
  };
  // What builds on a server file is one too; a few rounds reach the end of any plan.
  for (let round = 0; round < 8; round += 1) {
    for (const task of tasks) {
      if (task.dependsOn.some(server)) for (const file of files(task)) if (out.get(file) === "shared") out.set(file, "server");
    }
  }
  return out;
}

export interface BrowserImport {
  readonly name: string;
  readonly from: string;
  readonly side: Side;
}

/** For a task that writes browser files: the file that has each export of what it builds on. An index only hands on. */
export function browserImports(tasks: readonly Planned[], taskId: string): BrowserImport[] {
  const byId = new Map(tasks.map((task) => [task.id, task] as const));
  const task = byId.get(taskId);
  if (task === undefined || !task.writeScope.some((file) => CODE.test(file) && BROWSER.test(file))) return [];
  const sides = fileSides(tasks);
  const wanted = new Set(task.dependsOn.flatMap((id) => byId.get(id)?.exports ?? []).filter((name) => !/^(?:GET|POST|PUT|PATCH|DELETE|default)$/.test(name)));
  return [...wanted].flatMap((name) => {
    const writer = tasks.find((other) => other.id !== taskId && other.exports.includes(name) && other.writeScope.some((file) => CODE.test(file) && !DOOR.test(file)));
    const from = writer?.writeScope.find((file) => CODE.test(file) && !DOOR.test(file));
    return from === undefined ? [] : [{ name, from, side: sides.get(from) ?? "shared" }];
  });
}

/** What is wrong for the browser in a task's answer: pages handed out by an index, a helper taken from a server file. */
export function sideMisfits(tasks: readonly Planned[], taskId: string, detail: TaskDetail): string[] {
  const task = tasks.find((one) => one.id === taskId);
  if (task === undefined) return [];
  const found: string[] = [];
  if (task.writeScope.some((file) => DOOR.test(file))) {
    for (const item of detail.exports.filter((one) => one.kind === "component")) {
      found.push(`Your index.ts exports the page ${item.name}. index.ts is the server side of a feature: remove that export and its step; the page table imports each page from its own file.`);
    }
  }
  for (const taken of browserImports(tasks, taskId)) {
    const signature = detail.scope_steps.some((step) => new RegExp(`(?:import|call|use)s?\\b[^.]{0,40}\\b${taken.name}\\b`, "i").test(step.detail));
    const pure = /^(?:format|parse|validate|to|is)[A-Z]/.test(taken.name);
    if (taken.side === "server" && pure && signature) {
      found.push(`Your steps use ${taken.name}, which lives in the server file ${taken.from}: a page must not import it. Write that small helper in one of your own files that imports no server code, and say so in the steps.`);
    }
  }
  return found;
}

const NO_PAGE_HERE = "Export no page here: the page table imports each page from its own file.";

/** The same answer without pages in an index, for what no repair changed. No other work of a step is dropped. */
export function withoutPagesInIndex(tasks: readonly Planned[], taskId: string, detail: TaskDetail): TaskDetail {
  const task = tasks.find((one) => one.id === taskId);
  if (task === undefined || !task.writeScope.some((file) => DOOR.test(file))) return detail;
  const pages = new Set(detail.exports.filter((one) => one.kind === "component").map((one) => one.name));
  if (pages.size === 0) return detail;
  const any = `(?:${[...pages].join("|")})`;
  const named = new RegExp(`\\b${any}\\b`);
  // Only a step that says nothing but "export these pages" is replaced.
  const only = new RegExp(`^\\s*(?:re-?)?export\\s+(?:the\\s+)?\\{?\\s*${any}(?:\\s*(?:,|and)\\s*${any})*\\s*\\}?(?:\\s+(?:page|component)s?)?(?:\\s+from\\s+(?:the\\s+)?[\\w./'"-]+(?:\\s+(?:page|module|file))*)?\\s*\\.?\\s*$`, "i");
  return {
    ...detail,
    exports: detail.exports.filter((one) => !pages.has(one.name)),
    scope_steps: detail.scope_steps.map((step) => {
      if (only.test(step.detail)) return { ...step, title: "Leave the pages out", detail: NO_PAGE_HERE };
      return named.test(step.detail) ? { ...step, detail: `${step.detail} ${NO_PAGE_HERE}` } : step;
    }),
  };
}
