import path from "node:path";
import { pathToFileURL } from "node:url";
import { repositoryRoot } from "./paths.js";
import type { DiagramSpec, SystemSkeleton } from "./types.js";

interface MermaidParseModule {
  parseMermaidDiagram(source: string): Promise<{ diagramType: string }>;
}

let parser: Promise<MermaidParseModule> | null = null;

export async function verifyMermaidSyntax(
  source: string,
): Promise<{ ok: true; diagramType: string } | { ok: false; message: string }> {
  try {
    const parsed = await (await loadParser()).parseMermaidDiagram(source);
    return { ok: true, diagramType: parsed.diagramType };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message };
  }
}

/**
 * Makes a flowchart parse (BUG-024). Every node label in `[..]`, `(..)` or `{..}` is quoted as `id["…"]`
 * with `"` written `#quot;`, `<` as `#lt;` and `>` as `#gt;`, so brackets, braces, semicolons and angle
 * brackets inside a label cannot break the grammar. A node id that does not start with a letter (`1abc`,
 * `_x`) becomes `n1abc`, and the rename is applied to every use of that id on the diagram. A rename never
 * clashes with an id already in the source, or with another rename (a counter is appended).
 *
 * Left alone: text already in quotes, edge labels between `|` bars, and directive lines (`style`,
 * `classDef`, `class`, `linkStyle`, `click`, `%%`). Shapes with doubled brackets (`[[`, `((`, `{{`) are not
 * touched.
 */
export function quoteFlowchartLabels(source: string): string {
  // Labels are quoted on the whole line: a label may hold quotes of its own, which the code-only split would cut.
  const quoted = source.split("\n").map((line) => (DIRECTIVE.test(line) ? line : quoteNodeLabels(line)));
  const renames = digitIdRenames(quoted);
  if (renames.size === 0) return quoted.join("\n");
  return quoted.map((line) => renameLine(line, renames)).join("\n");
}

/** Renames the node ids on one line: the code of a node line, or the id list of a `style`, `class` or `click` line. */
function renameLine(line: string, renames: ReadonlyMap<string, string>): string {
  if (DIRECTIVE.test(line)) {
    return line.replace(/^(\s*(?:style|class|click)\s+)(\S+)/, (_match, head: string, ids: string) =>
      head + ids.split(",").map((id) => renames.get(id) ?? id).join(","),
    );
  }
  return mapCode(line, (code) => code.replace(LEADING_NON_LETTER, (token) => renames.get(token) ?? token));
}

/** Quoted text and edge labels, which the rewrites leave alone. */
const OPAQUE = /"[^"\n]*"|\|[^|\n]*\|/g;
const DIRECTIVE = /^\s*(style|classDef|class|linkStyle|click|%%)\b/;
/** An id that does not start with a letter. The lookbehind keeps it whole: `12ab` is one token. */
const LEADING_NON_LETTER = /(?<![\w#:-])([0-9_][\w-]*)/g;
/** One node definition with a single bracket pair. Each alternative captures the label and its shape. */
const NODE_LABEL =
  /(?<![\w-])([A-Za-z0-9_][\w-]*)(?:\[(?!["[({])([^\]\n]*)\]|\((?!["[({])([^)\n]*)\)|\{(?!["[({])([^}\n]*)\})/g;

/** Applies `fn` to the code of a line, skipping quoted text and edge labels. */
function mapCode(line: string, fn: (code: string) => string): string {
  let out = "";
  let last = 0;
  for (const match of line.matchAll(OPAQUE)) {
    out += fn(line.slice(last, match.index)) + match[0];
    last = (match.index ?? 0) + match[0].length;
  }
  return out + fn(line.slice(last));
}

function escapeLabel(text: string): string {
  return text.replaceAll('"', "#quot;").replaceAll("<", "#lt;").replaceAll(">", "#gt;");
}

function quoteNodeLabels(code: string): string {
  return code.replace(NODE_LABEL, (_match, id: string, square?: string, round?: string, curly?: string) => {
    if (square !== undefined) return `${id}["${escapeLabel(square)}"]`;
    if (round !== undefined) return `${id}("${escapeLabel(round)}")`;
    return `${id}{"${escapeLabel(curly ?? "")}"}`;
  });
}

/** Maps each id that starts with a non-letter to `n<id>`, unique against every id already in the diagram. */
function digitIdRenames(lines: readonly string[]): Map<string, string> {
  const used = new Set<string>();
  const found: string[] = [];
  for (const line of lines) {
    if (DIRECTIVE.test(line)) continue;
    mapCode(line, (code) => {
      for (const token of code.matchAll(/[\w-]+/g)) used.add(token[0]);
      for (const token of code.matchAll(LEADING_NON_LETTER)) if (!found.includes(token[1]!)) found.push(token[1]!);
      return code;
    });
  }
  const renames = new Map<string, string>();
  for (const token of found) {
    let candidate = `n${token}`;
    let counter = 2;
    while (used.has(candidate)) candidate = `n${token}_${String(counter++)}`;
    used.add(candidate);
    renames.set(token, candidate);
  }
  return renames;
}

export function quoteSkeletonDiagrams(skeleton: SystemSkeleton): SystemSkeleton {
  return {
    ...skeleton,
    diagrams: skeleton.diagrams.map((diagram) => quoteDiagram(diagram)),
  };
}

function quoteDiagram(diagram: DiagramSpec): DiagramSpec {
  return { ...diagram, source: quoteFlowchartLabels(diagram.source) };
}

function loadParser(): Promise<MermaidParseModule> {
  if (!parser) {
    const file = path.join(repositoryRoot(), "packages", "planner", "src", "system-arch", "vendor", "mermaid-parse.mjs");
    parser = import(pathToFileURL(file).href) as Promise<MermaidParseModule>;
  }
  return parser;
}
