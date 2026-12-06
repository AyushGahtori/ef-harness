/** A task parsed from `IMPLEMENTATION_TASKS.md`, in either the gold (`### Task NNN: ...`) or rendered (`## Task NNN ...`) layout. */
export interface ParsedTask {
  readonly number: number;
  readonly title: string;
  /** Header fields keyed by lower-cased label, e.g. `depends on`, `owned write scope`. */
  readonly fields: Readonly<Record<string, string>>;
  readonly steps: readonly string[];
  readonly edgeCases: readonly string[];
  readonly invariants: readonly string[];
  readonly harmony: readonly string[];
  readonly verification: readonly string[];
  /** Task numbers named in `Depends On`. */
  readonly dependsOn: readonly number[];
  /** `Depends On` held something that is not a task number (for example `unresolved: ...`). */
  readonly unresolvedDependencies: boolean;
  readonly writeScope: readonly string[];
  /** Every line of the task, trimmed, for specificity checks. */
  readonly lines: readonly string[];
  readonly raw: string;
}

const TASK_HEADING = /^#{2,3}\s+Task\s+(\d+)\b[:\s—-]*(.*)$/;
const SECTION_HEADING = /^#{4}\s+(.*)$/;
const FIELD_LINE = /^-\s+(?:\*\*)?([A-Za-z][A-Za-z &/,'()-]*?)(?::\*\*|\*\*:|:)\s*(.*)$/;

type SectionKind = "scope" | "edge" | "invariants" | "harmony" | "verification" | "other";

function sectionKind(heading: string): SectionKind {
  const text = heading.toLowerCase();
  if (/verification|acceptance|testing/.test(text)) return "verification";
  if (/edge case|failure mode/.test(text)) return "edge";
  if (/invariant|bug prevention/.test(text)) return "invariants";
  if (/harmony|branch isolation|multi-agent/.test(text)) return "harmony";
  if (/scope|implementation requirement/.test(text)) return "scope";
  return "other";
}

function cleanItem(line: string): string {
  return line
    .replace(/^-\s+/, "")
    .replace(/^\[[ xX]\]\s+/, "")
    .trim();
}

export function globToPrefix(glob: string): string {
  return glob
    .trim()
    .replace(/^\.\//, "")
    .replace(/\/?\*\*.*$/, "")
    .replace(/\/?\*.*$/, "");
}

export function parseWriteScope(value: string): string[] {
  const out: string[] = [];
  const ticked = [...value.matchAll(/`([^`]+)`/g)].map((match) => match[1] as string);
  const parts =
    ticked.length > 0
      ? ticked
      : value
          .replace(/\([^)]*\)/g, "")
          .split(/,|\band\b/)
          .map((part) => part.trim());
  for (const part of parts) {
    const trimmed = part.trim().replace(/[.;]$/, "");
    if (trimmed.length > 0 && /[/.*]/.test(trimmed)) out.push(trimmed);
  }
  return out;
}

function parseDependsOn(rawValue: string): { numbers: number[]; unresolved: boolean } {
  // Parenthetical notes ("(coordinates findings with Task 003)") and slugs are not dependencies.
  const value = rawValue.replace(/\([^)]*\)/g, "");
  if (/^\s*`?none`?\s*$/i.test(value) || value.trim() === "") return { numbers: [], unresolved: false };
  const numbers = new Set<number>();
  for (const match of value.matchAll(/Task\s+(\d+)/g)) numbers.add(Number(match[1]));
  // `Tasks 040–044` or `Tasks 007, 008`
  for (const match of value.matchAll(/Tasks\s+(\d+)\s*[–-]\s*(\d+)/g)) {
    for (let n = Number(match[1]); n <= Number(match[2]) && n - Number(match[1]) < 200; n += 1) numbers.add(n);
  }
  return { numbers: [...numbers].sort((a, b) => a - b), unresolved: /unresolved/i.test(rawValue) };
}

export function parseTaskMarkdown(markdown: string): ParsedTask[] {
  const lines = markdown.split(/\r?\n/);
  const starts: Array<{ index: number; number: number; title: string }> = [];
  let inFence = false;
  lines.forEach((line, index) => {
    if (/^```/.test(line)) inFence = !inFence;
    if (inFence) return;
    const match = TASK_HEADING.exec(line);
    if (match !== null) starts.push({ index, number: Number(match[1]), title: (match[2] ?? "").trim() });
  });
  return starts.map((start, position) => {
    const end = starts[position + 1]?.index ?? lines.length;
    const body = lines.slice(start.index + 1, end);
    const fields: Record<string, string> = {};
    const buckets: Record<SectionKind, string[]> = {
      scope: [],
      edge: [],
      invariants: [],
      harmony: [],
      verification: [],
      other: [],
    };
    let kind: SectionKind | null = null;
    for (const raw of body) {
      const line = raw.trimEnd();
      const heading = SECTION_HEADING.exec(line.trim());
      if (heading !== null) {
        kind = sectionKind(heading[1] ?? "");
        continue;
      }
      if (/^#{1,3}\s/.test(line.trim())) continue;
      if (line.trim() === "") continue;
      if (kind === null) {
        const field = FIELD_LINE.exec(line.trim());
        if (field !== null) fields[(field[1] ?? "").trim().toLowerCase()] = (field[2] ?? "").trim();
        continue;
      }
      const bucket = buckets[kind];
      if (/^-\s+/.test(line.trim())) bucket.push(cleanItem(line.trim()));
      else if (bucket.length > 0) bucket[bucket.length - 1] += ` ${line.trim()}`;
    }
    const scopeKey = Object.keys(fields).find((key) => key.includes("write scope"));
    const dependsKey = Object.keys(fields).find((key) => key.startsWith("depends on"));
    const depends = parseDependsOn(dependsKey === undefined ? "" : (fields[dependsKey] ?? ""));
    return {
      number: start.number,
      title: start.title,
      fields,
      steps: buckets.scope,
      edgeCases: buckets.edge,
      invariants: buckets.invariants,
      harmony: buckets.harmony,
      verification: buckets.verification,
      dependsOn: depends.numbers.filter((n) => n !== start.number),
      unresolvedDependencies: depends.unresolved,
      writeScope: scopeKey === undefined ? [] : parseWriteScope(fields[scopeKey] ?? ""),
      lines: body.map((line) => line.trim()).filter((line) => line.length > 0),
      raw: [lines[start.index] ?? "", ...body].join("\n"),
    };
  });
}

export function fieldOf(task: ParsedTask, ...labels: string[]): string {
  for (const label of labels) {
    const key = Object.keys(task.fields).find((candidate) => candidate.includes(label));
    if (key !== undefined) return task.fields[key] ?? "";
  }
  return "";
}

/** Two write scopes overlap when one's directory prefix contains the other's. */
export function scopesOverlap(a: string, b: string): boolean {
  const left = globToPrefix(a);
  const right = globToPrefix(b);
  if (left === "" || right === "") return true;
  if (left === right) return true;
  return left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}
