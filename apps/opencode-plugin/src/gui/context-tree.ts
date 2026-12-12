import type { DiscoveryQaEntry } from "../rpc.js";

/**
 * The file explorer and the question progress of the EF Context panel, as plain functions, so the grouping, the counts and
 * the "new file" detection are tested without a window (the rendering is in context-panel.tsx).
 */

const PLAN_PREFIX = ".ef-harness/plans/";
const DRAFT_PREFIX = ".ef-harness/draft/";

export type SectionId = "draft" | "plan" | "architecture" | "features" | "tasks" | "tests" | "notes" | "other";

export const SECTIONS: Readonly<Record<SectionId, { readonly label: string; readonly hint: string }>> = {
  draft: { label: "Draft", hint: "Work in progress: EF writes these as it thinks. The final plan replaces them when planning succeeds." },
  plan: { label: "Plan", hint: "The plan documents" },
  architecture: { label: "Architecture", hint: "Stack, features and contracts" },
  features: { label: "Features", hint: "One file per feature, plus its journey test" },
  tasks: { label: "Tasks", hint: "One instruction page per task" },
  tests: { label: "Tests", hint: "Journey tests: each runs a feature's main flow end to end, as a check after the build" },
  notes: { label: "Notes", hint: "Decisions and notes" },
  other: { label: "Other", hint: "Other files EF wrote" },
};

const SECTION_ORDER: readonly SectionId[] = ["draft", "plan", "architecture", "features", "tasks", "tests", "notes", "other"];

/** The path without EF's plans folder, so "features/F-Auth.json" reads the same wherever it was written. */
export function displayPath(file: string): string {
  if (file.startsWith(DRAFT_PREFIX)) return file.slice(".ef-harness/".length);
  return file.startsWith(PLAN_PREFIX) ? file.slice(PLAN_PREFIX.length) : file;
}

/** Which section a file belongs to, from its display path. */
export function sectionOf(display: string): SectionId {
  if (display.startsWith("draft/")) return "draft";
  // Every test file goes into one Tests section, wherever EF wrote it.
  if (fileKind(display.split("/").pop()!) === "test") return "tests";
  const segments = display.split("/");
  const first = segments[0]!.toLowerCase();
  if (segments.length === 1) {
    if (first.startsWith("architecture")) return "architecture";
    if (first.startsWith("decision") || first.startsWith("note")) return "notes";
    return "plan";
  }
  if (first === "features") return "features";
  if (first === "tasks") return "tasks";
  if (first === "architecture") return "architecture";
  if (first === "notes" || first === "decisions" || first === "docs") return "notes";
  return "other";
}

export type FileKind = "doc" | "data" | "test" | "code";

export function fileKind(name: string): FileKind {
  const lower = name.toLowerCase();
  if (lower.includes(".test.") || lower.includes(".spec.")) return "test";
  if (lower.endsWith(".md") || lower.endsWith(".txt")) return "doc";
  if (lower.endsWith(".json") || lower.endsWith(".yml") || lower.endsWith(".yaml")) return "data";
  return "code";
}

interface FolderNode {
  readonly name: string;
  readonly id: string;
  readonly folders: Map<string, FolderNode>;
  readonly files: { readonly name: string; readonly file: string }[];
}

const folderNode = (name: string, id: string): FolderNode => ({ name, id, folders: new Map(), files: [] });

function countFiles(node: FolderNode): number {
  let total = node.files.length;
  for (const child of node.folders.values()) total += countFiles(child);
  return total;
}

export type ExplorerRow =
  | { readonly kind: "section"; readonly id: string; readonly depth: 0; readonly label: string; readonly hint: string; readonly count: number; readonly open: boolean; readonly section: SectionId }
  | { readonly kind: "folder"; readonly id: string; readonly depth: number; readonly label: string; readonly count: number; readonly open: boolean }
  | { readonly kind: "file"; readonly id: string; readonly depth: number; readonly label: string; readonly file: string; readonly fileKind: FileKind; readonly isNew: boolean };

export interface ExplorerInput {
  readonly files: readonly string[];
  /** Ids of the folders the person collapsed (or expanded, when `collapseByDefault` is set). */
  readonly toggled: ReadonlySet<string>;
  /** True for a big project: only the sections start open, and a toggle opens a folder. */
  readonly collapseByDefault: boolean;
  /** Files that appeared since the panel was opened, for the "new" dot. */
  readonly fresh: ReadonlySet<string>;
}

/** A project with more files than this starts with its folders closed, so the panel stays short. */
export const AUTO_COLLAPSE_ABOVE = 40;

const sortFolder = (a: FolderNode, b: FolderNode): number => a.name.localeCompare(b.name, undefined, { numeric: true });

/** The explorer as one flat list of rows (sections, folders, files), already honouring what is open. */
export function explorerRows(input: ExplorerInput): ExplorerRow[] {
  const roots = new Map<SectionId, FolderNode>();
  for (const file of input.files) {
    const display = displayPath(file);
    const section = sectionOf(display);
    let root = roots.get(section);
    if (!root) {
      root = folderNode(section, `s:${section}`);
      roots.set(section, root);
    }
    const segments = display.split("/");
    // A section named after its own folder (features/, tasks/) does not repeat that folder inside itself.
    const inner = segments.length > 1 && section !== "other" && ["draft", "features", "tasks", "architecture", "notes", "decisions", "docs"].includes(segments[0]!.toLowerCase()) ? segments.slice(1) : segments;
    let node = root;
    for (const segment of inner.slice(0, -1)) {
      let child = node.folders.get(segment);
      if (!child) {
        child = folderNode(segment, `${node.id}/${segment}`);
        node.folders.set(segment, child);
      }
      node = child;
    }
    node.files.push({ name: inner[inner.length - 1]!, file });
  }

  const isOpen = (id: string, defaultOpen: boolean): boolean => (input.toggled.has(id) ? !defaultOpen : defaultOpen);
  const rows: ExplorerRow[] = [];
  const walk = (node: FolderNode, depth: number): void => {
    for (const child of [...node.folders.values()].sort(sortFolder)) {
      const open = isOpen(child.id, !input.collapseByDefault);
      rows.push({ kind: "folder", id: child.id, depth, label: child.name, count: countFiles(child), open });
      if (open) walk(child, depth + 1);
    }
    for (const entry of [...node.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      rows.push({ kind: "file", id: entry.file, depth, label: entry.name, file: entry.file, fileKind: fileKind(entry.name), isNew: input.fresh.has(entry.file) });
    }
  };
  for (const section of SECTION_ORDER) {
    const root = roots.get(section);
    if (!root) continue;
    const open = isOpen(root.id, true);
    rows.push({ kind: "section", id: root.id, depth: 0, label: SECTIONS[section].label, hint: SECTIONS[section].hint, count: countFiles(root), open, section });
    if (open) walk(root, 1);
  }
  return rows;
}

/** The files in `next` that were not in `previous`. An empty `previous` (the first read) marks nothing as new. */
export function newFiles(previous: ReadonlySet<string> | null, next: readonly string[]): string[] {
  if (previous === null) return [];
  return next.filter((file) => !previous.has(file));
}

export interface AnswerProgress {
  readonly answered: number;
  readonly total: number;
  readonly line: string;
}

export function answerProgress(entries: readonly DiscoveryQaEntry[]): AnswerProgress {
  const answered = entries.filter((entry) => entry.answer.length > 0).length;
  const total = entries.length;
  return { answered, total, line: total === 0 ? "No questions yet" : answered === total ? `All ${String(total)} answered` : `${String(answered)} of ${String(total)} answered` };
}
