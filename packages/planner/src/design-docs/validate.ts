import type { DesignDocumentKind } from "./types.js";
import {
  DESIGN_DOC_MINIMUM_PARAGRAPHS,
  DESIGN_DOC_MINIMUM_WORDS,
  DESIGN_DOC_TEMPLATES,
} from "./prompts.js";

export interface DesignDocumentValidation {
  readonly ok: boolean;
  readonly problems: readonly string[];
  readonly words: number;
  readonly paragraphs: number;
  readonly headings: readonly string[];
  /** The text to save: outer fences and a short preamble are removed, line endings are LF. */
  readonly markdown: string;
}

interface LinkRequirement {
  readonly label: string;
  readonly pattern: RegExp;
}

const LINK_REQUIREMENTS: Readonly<Record<DesignDocumentKind, readonly LinkRequirement[]>> = {
  architecture: [
    {
      label: "a feature document (features/<feature-id>.md)",
      pattern: /\]\((?:\.\/)?features\/[^)\s]+\.md(?:#[^)]*)?\)/,
    },
    { label: "master-plan.md", pattern: /\]\((?:\.\/)?master-plan\.md(?:#[^)]*)?\)/ },
    { label: "a diagram (.mmd)", pattern: /\]\((?:\.\/)?diagrams\/[^)\s]+\.mmd(?:#[^)]*)?\)/ },
  ],
  feature: [
    { label: "../ARCHITECTURE.md", pattern: /\]\(\.\.\/ARCHITECTURE\.md(?:#[^)]*)?\)/ },
    {
      label: "a task file (../tasks/<NNN>-<slug>.md)",
      pattern: /\]\(\.\.\/tasks\/[^)\s]+\.md(?:#[^)]*)?\)/,
    },
    {
      label: "a diagram (../diagrams/*.mmd)",
      pattern: /\]\(\.\.\/diagrams\/[^)\s]+\.mmd(?:#[^)]*)?\)/,
    },
  ],
  plan: [
    { label: "ARCHITECTURE.md", pattern: /\]\((?:\.\/)?ARCHITECTURE\.md(?:#[^)]*)?\)/ },
    {
      label: "a feature document (features/<feature-id>.md)",
      pattern: /\]\((?:\.\/)?features\/[^)\s]+\.md(?:#[^)]*)?\)/,
    },
    {
      label: "a task file (tasks/<NNN>-<slug>.md)",
      pattern: /\]\((?:\.\/)?tasks\/[^)\s]+\.md(?:#[^)]*)?\)/,
    },
    { label: "a diagram (.mmd)", pattern: /\]\((?:\.\/)?diagrams\/[^)\s]+\.mmd(?:#[^)]*)?\)/ },
  ],
};

/** Strip a single outer fence, a short "here is the document" preamble, CRLF and surrounding whitespace. */
export function normalizeDesignDocument(raw: string): string {
  let text = raw.replace(/\r\n?/g, "\n").trim();
  // A short preamble and a fenced document together: unwrap the whole envelope before looking for the title.
  const envelope = /^(?:[^\n]*\n){0,2}\s*```[^\n]*\n([\s\S]*?)\n```\s*$/.exec(text);
  if (envelope !== null) text = envelope[1]!.trim();
  const title = /(^|\n)# \S/.exec(text);
  if (title !== null && title.index > 0) {
    const preamble = text.slice(0, title.index).trim();
    const lines = preamble.split("\n").filter((line) => line.trim().length > 0);
    if (lines.length <= 2 && !preamble.includes("\n## ")) text = text.slice(title.index).trim();
  }
  const outer = /^```[^\n]*\n([\s\S]*?)\n```\s*$/.exec(text);
  if (outer !== null) text = outer[1]!.trim();
  return `${text.replace(/\r\n?/g, "\n").trimEnd()}\n`;
}

function withoutFences(markdown: string): string {
  return markdown.replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, "");
}

function wordsOf(text: string): number {
  return text.trim().length === 0 ? 0 : text.trim().split(/\s+/).length;
}

function headingsOf(markdown: string): { title: readonly string[]; h2: readonly string[] } {
  const clean = withoutFences(markdown);
  const title = [...clean.matchAll(/^#\s+(.+?)\s*#*\s*$/gm)].map((match) => match[1]!.trim());
  const h2 = [...clean.matchAll(/^##\s+(.+?)\s*#*\s*$/gm)].map((match) => match[1]!.trim());
  return { title, h2 };
}

function normalizedHeading(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Prose blocks, not headings, lists, tables, quotes or code. A block needs at least 20 words to count. */
function proseParagraphs(markdown: string): number {
  const clean = withoutFences(markdown);
  return clean
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => {
      if (block.length === 0) return false;
      if (/^(?:#|[-*+]\s|\d+[.)]\s|\||>|```)/m.test(block)) return false;
      return wordsOf(block) >= 20;
    }).length;
}

/** Remove an entire section (heading through the next level-two heading) before checking placeholders. */
function withoutSection(markdown: string, heading: string): string {
  const wanted = normalizedHeading(heading);
  const lines = markdown.split("\n");
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const match = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (match !== null) skipping = normalizedHeading(match[1]!) === wanted;
    if (!skipping) kept.push(line);
  }
  return kept.join("\n");
}

export interface ValidateDesignDocumentOptions {
  /**
   * Relative target paths that exist in the plan pack for this document (collected from `facts.paths`).
   * When provided, any Markdown link targeting a `.md`, `.mmd`, or `.sql` file outside this set is flagged
   * so hallucinated links are caught and repaired before saving.
   */
  readonly knownPaths?: ReadonlySet<string>;
  /** The product's own screens, addresses and tables; an architecture document names a fair share of them. */
  readonly names?: readonly string[];
}

/** Collect every string path inside a document spec's `facts.paths` object into a normalized set. */
export function collectKnownPaths(paths: unknown): Set<string> {
  const out = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string" && value.trim().length > 0) {
      out.add(value.trim().replace(/^\.\//, ""));
    } else if (value !== null && typeof value === "object") {
      for (const child of Object.values(value as Record<string, unknown>)) visit(child);
    }
  };
  visit(paths);
  return out;
}

/** The reference-quality contract an authored document must satisfy before it replaces the rendered one. */
export function validateDesignDocument(
  kind: DesignDocumentKind,
  raw: string,
  options?: ValidateDesignDocumentOptions,
): DesignDocumentValidation {
  const markdown = normalizeDesignDocument(raw);
  const problems: string[] = [];
  const { title, h2 } = headingsOf(markdown);
  const words = wordsOf(withoutFences(markdown));
  const paragraphs = proseParagraphs(markdown);
  const normalized = new Set(h2.map(normalizedHeading));

  if (title.length !== 1) {
    problems.push(
      title.length === 0
        ? "missing the level-one title (# ...)"
        : "put more than one level-one title in the document",
    );
  }
  if (/^\s*```/.test(markdown)) problems.push("the whole document is wrapped in a code fence");
  if (/<document_facts>|<\/document_facts>/.test(markdown))
    problems.push("the facts block was copied into the document");
  if (/\bLEAFGROUP\b/i.test(markdown))
    problems.push("the internal token LEAFGROUP leaked into the document");
  if (/\[object Object\]/.test(markdown)) {
    problems.push("the document contains a JavaScript serialization artifact ([object Object])");
  }
  if (/\bEF[-\s]?Harness\b|\bharnessd\b/i.test(markdown)) {
    problems.push(
      "the authoring tool leaked into the document; it must describe only this product",
    );
  }
  const referenceMarkers = [
    "A developer can describe a project for an hour",
    "Coding harness architecture",
    "Provider connections, budgets and plan allowance",
    "Roadmap: building the harness in de-risked stages",
  ];
  if (referenceMarkers.some((marker) => markdown.includes(marker))) {
    problems.push("the document copied the reference sample instead of describing this product");
  }

  const intro = markdown.replace(/^#\s+.+\n?/, "").split(/^##\s+/m)[0] ?? "";
  if (wordsOf(withoutFences(intro)) < 20) {
    problems.push(
      "write one or two introductory paragraphs (at least 20 words) before the first ## section",
    );
  }

  for (const heading of DESIGN_DOC_TEMPLATES[kind]) {
    if (!normalized.has(normalizedHeading(heading)))
      problems.push(`missing required heading "## ${heading}"`);
  }

  if (words < DESIGN_DOC_MINIMUM_WORDS[kind]) {
    problems.push(
      `the document has ${String(words)} words; this kind needs at least ${String(DESIGN_DOC_MINIMUM_WORDS[kind])}`,
    );
  }
  if (paragraphs < DESIGN_DOC_MINIMUM_PARAGRAPHS[kind]) {
    problems.push(
      `the document has ${String(paragraphs)} explanatory paragraphs of 20+ words; this kind needs at least ${String(DESIGN_DOC_MINIMUM_PARAGRAPHS[kind])}. Replace identifier lists with prose.`,
    );
  }

  for (const requirement of LINK_REQUIREMENTS[kind]) {
    if (!requirement.pattern.test(markdown))
      problems.push(`missing required link to ${requirement.label}`);
  }

  if (options?.knownPaths !== undefined && options.knownPaths.size > 0) {
    const clean = withoutFences(markdown);
    const broken = new Set<string>();
    for (const match of clean.matchAll(/\]\(([^)\s]+)\)/g)) {
      const rawTarget = match[1] ?? "";
      if (/^(?:https?:|mailto:|#)/i.test(rawTarget)) continue;
      const target = rawTarget.split("#")[0]?.replace(/^\.\//, "") ?? "";
      if (target.length === 0 || !/\.(?:md|mmd|sql)$/i.test(target)) continue;
      if (!options.knownPaths.has(target)) broken.add(target);
    }
    if (broken.size > 0) {
      problems.push(
        `contains links to files that do not exist in facts.paths: ${[...broken].slice(0, 5).join(", ")}`,
      );
    }
  }

  // Judged by what it names, not by how it excuses itself: a text that knows the design speaks of its parts.
  const names = kind === "architecture" ? (options?.names ?? []) : [];
  if (names.length >= 3) {
    const prose = markdown.replace(/\]\([^)]*\)/g, "]()").toLowerCase();
    // "/api/orders/:id" is named by "/api/orders"; a table by its name as a word.
    const named = names.filter((name) => {
      const plain = name.toLowerCase().replace(/\/[:{].*$/, "");
      return plain.startsWith("/") ? prose.includes(plain) : new RegExp(`\\b${plain.replace(/[^a-z0-9_]/g, "")}\\b`).test(prose);
    });
    const wanted = Math.ceil(names.length / 3);
    if (named.length < wanted) {
      problems.push(`the document names ${String(named.length)} of the product's ${String(names.length)} screens, addresses and tables; it needs at least ${String(wanted)}. They are in <project_snapshot> and in the facts, for example ${names.filter((name) => !named.includes(name)).slice(0, 6).join(", ")}.`);
    }
  }

  const openQuestionsHeading =
    kind === "plan" ? "Open questions and assumptions" : "Open questions and not in scope";
  const outsideOpenQuestions = withoutSection(markdown, openQuestionsHeading)
    .replace(/\]\([^)]*\)/g, "]()")
    .replace(/`[^`]*`/g, "``");
  // Match real placeholder marks (the usual "decide later" and "still to be done" ones, with their colon, bracket or
  // dash) without falsely rejecting the same word as a domain term, in a hyphenated name or in a markdown task link.
  if (/\bTBD\b|\bTODO(?:\s*[:(\[]|\s+-)|\[TODO\]/i.test(outsideOpenQuestions)) {
    problems.push("the document leaves a TODO/TBD outside the open-questions section");
  }

  return {
    ok: problems.length === 0,
    problems,
    words,
    paragraphs,
    headings: h2,
    markdown,
  };
}

/** A second, plain-language turn after a document fails the contract. */
export function designDocumentRepairInstruction(problems: readonly string[]): string {
  return [
    "The document you just wrote failed these checks:",
    ...problems.map((problem, index) => `${String(index + 1)}. ${problem}`),
    "",
    "Rewrite the complete document, fixing every check. Keep the same title, file path and facts.",
    "Return only the corrected Markdown file; do not wrap it in a code fence and do not explain the edits.",
  ].join("\n");
}
