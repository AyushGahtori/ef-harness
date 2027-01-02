/**
 * What a worker is handed: the task first and whole, then the few project rules that touch it.
 * A planned brief opens with every rule of the whole app. Cut to size from there, a big app's brief was nothing but
 * those rules: the steps, the edge cases and the tests of the task itself fell off the end.
 */
import type { ProjectStateDb } from "@ef-harness/db";
import { limitBrief, sqlAll } from "./build-coordinator-support.js";

/** The most the task's own part may carry, about 8,000 tokens. A planned task stays below it. */
export const MAX_TASK_CHARS = 32_000;
/** The most the rules of the whole app may take, and never more than half of what the task itself takes. */
export const MAX_RULES_CHARS = 6_000;

export interface BriefTask {
  readonly taskId: string;
  readonly writeScope: readonly string[];
}

export function briefForWorker(db: ProjectStateDb, task: BriefTask, stored: string): string {
  const text = stored.replace(/\n{3,}/g, "\n\n");
  const start = text.indexOf("## START\n");
  const end = text.indexOf("\n## END\n");
  const rulesAt = text.indexOf("\nuniversal:\n");
  if (start < 0 || end < start || rulesAt < 0 || rulesAt > start) return limitBrief(text);

  const fields = fieldsOf(db, task.taskId);
  const head = text.slice(0, rulesAt).trim();
  const rules = text.slice(rulesAt + "\nuniversal:\n".length, start).trim();
  const opening = withoutList(text.slice(start + "## START\n".length, text.indexOf("\n## MIDDLE")), "highlights:");
  const middle = text.slice(text.indexOf("\n## MIDDLE") + "\n## MIDDLE".length, end).replace(/\ncould:\n[\s\S]*$/, "");
  // Words put behind the checklist later on, such as a file the task may write as well.
  const added = text.slice(end).split("\n\n").slice(1).join("\n\n").trim();

  const addresses = addressesOf(db, task);
  const interfaces = interfaceLines(addresses);
  const tests = testLines(db, task, addresses, fields, `${opening}\n${middle}`);
  let body = middle;
  if (interfaces !== "") body = withoutSection(body, "contracts");
  if (tests !== "") body = withoutSection(body, "visible-checks");
  const own = [
    `# Your task\n${opening.trim()}`,
    body.trim(),
    interfaces === "" ? "" : `### interfaces\n${interfaces}`,
    tests === "" ? text.slice(end + "\n## END\n".length).split("\n\n")[0]! : `### tests\n${tests}`,
    handover(db, task.taskId),
    added,
  ]
    .filter((part) => part.trim() !== "")
    .join("\n\n");
  const kept = limitBrief(own, MAX_TASK_CHARS);
  return `${kept}\n\n# The project\n${head}\n${rulesFor(rules, kept)}`;
}

function fieldsOf(db: ProjectStateDb, id: string): Record<string, unknown> {
  const row = sqlAll(db, "SELECT fields FROM nodes WHERE id = ?", [id])[0];
  return parse(row?.fields);
}

function parse(value: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const words = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function withoutList(text: string, heading: string): string {
  const at = text.indexOf(`\n${heading}`);
  return (at < 0 ? text : text.slice(0, at)).replace(/\ninvariants:\s*$/, "").trim();
}

function withoutSection(text: string, name: string): string {
  const at = text.indexOf(`\n### ${name}\n`);
  if (at < 0) return text;
  const next = text.indexOf("\n### ", at + 5);
  return next < 0 ? text.slice(0, at) : `${text.slice(0, at)}${text.slice(next)}`;
}

interface Address {
  readonly id: string;
  readonly name: string;
  readonly text: string;
  readonly fields: Record<string, unknown>;
  /** The task writes the file that answers it. */
  readonly made: boolean;
}

function addressesOf(db: ProjectStateDb, task: BriefTask): Address[] {
  return sqlAll(
    db,
    "SELECT n.id AS id, n.text AS text, n.fields AS fields, MAX(e.type = 'produces_contract') AS produces FROM edges e JOIN nodes n ON n.id = e.dst WHERE e.src = ? AND e.type IN ('consumes_contract', 'produces_contract') AND e.valid_to_rev IS NULL AND n.status = 'active' GROUP BY n.id ORDER BY n.id",
    [task.taskId],
  ).map((row) => {
    const fields = parse(row.fields);
    const name = [words(fields.method), words(fields.route)].filter(Boolean).join(" ");
    return { id: String(row.id), name: name === "" ? String(row.id) : name, text: words(row.text), fields, made: Number(row.produces) === 1 || task.writeScope.includes(words(fields.entry_point)) };
  });
}

/** Each address the task makes or calls, with what goes in, what comes out and every refusal. */
function interfaceLines(addresses: readonly Address[]): string {
  return [...addresses]
    .sort((left, right) => Number(right.made) - Number(left.made))
    .map(({ name, text, fields, made }) => {
      const statuses = (Array.isArray(fields.statuses) ? fields.statuses : []).map((item) => parse(item)).map((item) => `${String(item.code)}${words(item.error_code) === "" ? "" : ` ${words(item.error_code)}`} (${words(item.when)})`);
      return [
        `- ${made ? "You make" : "You use"} ${name}: ${text}`,
        words(fields.request_type) === "" ? "" : `  takes ${words(fields.request_type)}`,
        words(fields.response_type) === "" ? "" : `  gives ${words(fields.response_type)}`,
        statuses.length === 0 ? "" : `  answers ${statuses.join("; ")}`,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");
}

/** The tests the plan shows for this task, with what is called and what must come back; its feature's others by name. */
function testLines(db: ProjectStateDb, task: BriefTask, addresses: readonly Address[], fields: Record<string, unknown>, taskText: string): string {
  const visible = parse(fields.brief_packet).checks_visible;
  const ids = Array.isArray(visible) ? visible.filter((id): id is string => typeof id === "string") : [];
  const checks = ids.flatMap((id) => {
    const row = sqlAll(db, "SELECT text, fields FROM nodes WHERE id = ? AND kind = 'check' AND status = 'active'", [id])[0];
    const check = parse(row?.fields);
    return row === undefined || check.visibility !== "visible" ? [] : [{ id: id.replace(/^check:/, ""), text: words(row.text), check }];
  });
  if (checks.length === 0) return "";
  const made = new Set(addresses.filter((address) => address.made).map((address) => address.name));
  const wholeFeature = fields.task_type === "feature_integration" || fields.task_type === "completion";
  const isOwn = ({ check }: (typeof checks)[number]): boolean => {
    const entry = words(check.entry_point);
    if (wholeFeature || task.writeScope.includes(entry) || made.has(entry)) return true;
    const name = words(check.export);
    return check.kind === "ui" && check.gate !== "feature_journey" && /^\w+$/.test(name) && new RegExp(`\\b${name}\\b`).test(taskText);
  };
  const own = checks.filter(isOwn);
  const shown = own.length > 0 ? own : checks;
  const others = checks.filter((item) => !shown.includes(item)).map((item) => item.id);
  return [
    ...shown.map(({ id, text, check }) => {
      const call = check.kind === "unit" ? `${words(check.export)} in ${words(check.entry_point)}` : words(check.entry_point);
      const input = words(check.input);
      const expected = words(check.expected);
      return `- ${id}: ${[call, input === "" ? "" : `given ${input}`, expected === "" || expected === "true" ? "" : `expects ${expected}`].filter(Boolean).join(", ")}: ${text}`;
    }),
    ...(others.length === 0 ? [] : [`Not yours, other tasks of this feature make these pass: ${others.join(", ")}.`]),
  ].join("\n");
}

/** What this task is merged after, and who builds on it. */
function handover(db: ProjectStateDb, taskId: string): string {
  const ids = (sql: string) => sqlAll(db, sql, [taskId]).map((row) => String(row.id));
  const before = ids("SELECT DISTINCT dst AS id FROM edges WHERE src = ? AND type = 'depends_on' AND valid_to_rev IS NULL ORDER BY dst");
  const after = ids("SELECT DISTINCT src AS id FROM edges WHERE dst = ? AND type = 'depends_on' AND valid_to_rev IS NULL ORDER BY src");
  if (before.length + after.length === 0) return "";
  return [
    "### where it fits",
    ...(before.length === 0 ? [] : [`Already merged, build on it: ${before.join(", ")}.`]),
    ...(after.length === 0 ? [] : [`Merged after yours and building on it: ${after.join(", ")}.`]),
  ].join("\n");
}

const COMMON = new Set(["about", "after", "again", "before", "every", "never", "other", "their", "there", "these", "which", "while", "answer", "answers", "takes", "gives"]);
const termsOf = (text: string): Set<string> => new Set((text.toLowerCase().match(/[a-z][a-z0-9_-]{4,}/g) ?? []).filter((term) => !COMMON.has(term)));

/** The project's rules that speak about what this task touches, in their own order. One the task quotes already is left out. */
function rulesFor(rules: string, task: string): string {
  const lines = rules.split(/\n(?=- )/).filter((line) => line.trim() !== "");
  const known = termsOf(task);
  const room = Math.min(MAX_RULES_CHARS, Math.max(1_500, Math.floor(task.length / 2)));
  const ranked = lines
    .map((line, index) => {
      const id = /^- ([\w:-]+): /.exec(line)?.[1];
      const terms = [...termsOf(line)];
      const score = terms.filter((term) => known.has(term)).length / Math.max(4, terms.length);
      return { line, index, score, quoted: id !== undefined && task.includes(`[${id}]`) };
    })
    .filter((item) => !item.quoted && item.score >= 0.2)
    // A link of a page this task never names is another task's work.
    .filter(({ line }) => !/^- The page (\S+) has a link /.test(line) || task.includes(/^- The page (\S+)/.exec(line)![1]!))
    .sort((left, right) => right.score - left.score || left.index - right.index);
  const kept: typeof ranked = [];
  let used = 0;
  for (const item of ranked) {
    if (used + item.line.length + 1 > room) continue;
    kept.push(item);
    used += item.line.length + 1;
  }
  const left = lines.length - kept.length;
  return [
    "Rules that touch this task:",
    ...kept.sort((a, b) => a.index - b.index).map((item) => item.line),
    ...(left === 0 ? [] : [`…and ${String(left)} more rules of the whole app: look one up with kb.search when you need it.`]),
  ].join("\n");
}
