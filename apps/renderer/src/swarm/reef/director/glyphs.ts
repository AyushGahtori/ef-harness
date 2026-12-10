/**
 * Bottle glyphs (spec §3.4): a glyph is tied to the real event that caused it when one exists, and is a muted
 * filler otherwise. Pure mapping; the director decides when to spawn.
 */
import type { ActionVerb, ContextKind } from "@ef-harness/shared-contracts";
import { FILLER_GLYPHS } from "../atlas/props.js";

export type GlyphTone = "event" | "muted" | "alert";

export interface GlyphSpec {
  readonly ch: string;
  readonly tone: GlyphTone;
}

const CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "kt", "swift", "c", "cc", "cpp", "h", "hpp", "cs",
  "rb", "php", "sh", "ps1", "css",
]);

const SPEC_EXTENSIONS: ReadonlySet<string> = new Set([
  "md", "mdx", "yaml", "yml", "proto", "graphql", "gql", "sql", "prisma", "schema",
]);

function extensionOf(object: string): string | null {
  // Only the basename counts (so "dir.v2/README" has no extension), and a trailing ":line" is ignored.
  const base = (object.trim().replace(/:\d+$/, "").split(/[\\/]/).pop() ?? "").trim();
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return null;
  return base.slice(dot + 1).toLowerCase();
}

/** `{ }` for spec or contract documents, `<>` for code, `#` for any other file. Null when no file is named. */
export function glyphForAction(verb: ActionVerb, object: string): GlyphSpec | null {
  if (verb !== "Read" && verb !== "Write" && verb !== "Edit" && verb !== "Search") return null;
  const ext = extensionOf(object);
  if (ext === null) return null;
  if (SPEC_EXTENSIONS.has(ext)) return { ch: "{ }", tone: "event" };
  if (CODE_EXTENSIONS.has(ext) && verb !== "Read" && verb !== "Search") return { ch: "<>", tone: "event" };
  return { ch: "#", tone: "event" };
}

/** Glyph for a context hand-off: the orb trails glyphs that match the kind of information it carries. */
export function glyphForContextKind(kind: ContextKind): GlyphSpec {
  switch (kind) {
    case "spec":
    case "architecture":
    case "decision":
      return { ch: "{ }", tone: "event" };
    case "code":
      return { ch: "<>", tone: "event" };
    default:
      return { ch: "#", tone: "event" };
  }
}

export const GLYPH_BOARD: GlyphSpec = { ch: "@", tone: "event" };
export const GLYPH_BUDGET: GlyphSpec = { ch: "$", tone: "event" };
export const GLYPH_PROGRESS: GlyphSpec = { ch: "%", tone: "event" };
export const GLYPH_DEPENDENCY: GlyphSpec = { ch: "&", tone: "event" };
export const GLYPH_ERROR: GlyphSpec = { ch: "!", tone: "alert" };
export const GLYPH_QUESTION: GlyphSpec = { ch: "?", tone: "event" };

/** A random muted filler, chosen by the injected RNG so runs are reproducible in tests. */
export function pickFiller(random: () => number): GlyphSpec {
  const index = Math.min(FILLER_GLYPHS.length - 1, Math.max(0, Math.floor(random() * FILLER_GLYPHS.length)));
  return { ch: FILLER_GLYPHS[index] ?? "*", tone: "muted" };
}

/** Filler cadence (spec §3.4, about one a second). Slower when there is no context yet (spec §12). */
export function fillerIntervalMs(hasContext: boolean): number {
  return hasContext ? 1_000 : 2_000;
}
