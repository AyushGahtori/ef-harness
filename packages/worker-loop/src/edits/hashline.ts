import { createHash } from "node:crypto";
import { ReplaceLinesBoundsError, StaleRangeHashError, type EditFormat } from "./errors.js";
import { lineSpans } from "./text.js";

export interface ParsedHashAnchor {
  readonly lineNumber: number;
  readonly hash: string;
}

export interface ResolvedHashRange {
  readonly startLine: number;
  readonly endLine: number;
  readonly startOffset: number;
  readonly endOffset: number;
}

export interface ModelEditRouting {
  readonly primary: EditFormat;
  readonly enableHashRangeFallback: boolean;
  readonly wholeFileRewriteMaxLines: number;
}

/** Deterministic 4-hex content hash for one line (used in `line:xxxx` anchors). */
export function lineContentHash(lineText: string): string {
  return createHash("sha256").update(lineText, "utf8").digest("hex").slice(0, 4);
}

/** Formats a line anchor as `<lineNumber>:<4-hex>` (e.g. `14:a3f8`). */
export function hashAnchorOf(lineNumber: number, lineText: string): string {
  return `${String(lineNumber)}:${lineContentHash(lineText)}`;
}

/** Parses `<line>:<4-hex>` or `L<line>:<4-hex>` anchor notation. */
export function parseHashAnchor(ref: string): ParsedHashAnchor | null {
  const match = /^L?(\d+):([0-9a-f]{4,8})$/i.exec(ref.trim());
  if (!match) return null;
  const lineNumber = Number(match[1]);
  if (!Number.isSafeInteger(lineNumber) || lineNumber < 1) return null;
  return { lineNumber, hash: match[2]!.toLowerCase().slice(0, 4) };
}

/** Renders lines with hash anchors: `12:a3f8 | const total = 0;`. */
export function hashAnnotatedView(content: string, startLine: number, endLine: number): string {
  const spans = lineSpans(content);
  const start = Math.max(1, startLine);
  const end = Math.min(spans.length, Math.max(start, endLine));
  const width = Math.max(2, String(end).length);
  const rows: string[] = [];
  for (let line = start; line <= end; line += 1) {
    const body = spans[line - 1]?.text ?? "";
    rows.push(`${String(line).padStart(width, " ")}:${lineContentHash(body)} | ${body}`);
  }
  return rows.join("\n");
}

/**
 * Resolves a hash-anchored range (`startRef..endRef`, e.g. `"12:a3f8"` to `"18:0c2d"`).
 * Verifies exact content hashes at the requested lines (tolerating a unique +/-3 line shift if lines moved slightly),
 * otherwise throws `StaleRangeHashError` with a fresh hash-annotated view.
 */
export function resolveHashRange(
  content: string,
  startRef: string,
  endRef: string,
  filePath = "",
): ResolvedHashRange {
  const parsedStart = parseHashAnchor(startRef);
  const parsedEnd = parseHashAnchor(endRef);
  const spans = lineSpans(content);
  if (parsedStart === null || parsedEnd === null) {
    throw new ReplaceLinesBoundsError(filePath, parsedStart?.lineNumber ?? 0, parsedEnd?.lineNumber ?? 0, spans.length);
  }
  if (parsedStart.lineNumber > spans.length || parsedEnd.lineNumber > spans.length || parsedEnd.lineNumber < parsedStart.lineNumber) {
    throw new ReplaceLinesBoundsError(filePath, parsedStart.lineNumber, parsedEnd.lineNumber, spans.length);
  }

  const locate = (anchor: ParsedHashAnchor): number | null => {
    const direct = spans[anchor.lineNumber - 1];
    if (direct && lineContentHash(direct.text) === anchor.hash) return anchor.lineNumber;
    // Allow a unique small +/-3 line drift when adjacent lines were inserted/removed above.
    const hits: number[] = [];
    const lo = Math.max(1, anchor.lineNumber - 3);
    const hi = Math.min(spans.length, anchor.lineNumber + 3);
    for (let line = lo; line <= hi; line += 1) {
      const span = spans[line - 1];
      if (span && lineContentHash(span.text) === anchor.hash) hits.push(line);
    }
    return hits.length === 1 ? hits[0]! : null;
  };

  const resolvedStart = locate(parsedStart);
  const resolvedEnd = locate(parsedEnd);
  if (resolvedStart === null || resolvedEnd === null || resolvedEnd < resolvedStart) {
    const startSpan = spans[parsedStart.lineNumber - 1];
    const endSpan = spans[parsedEnd.lineNumber - 1];
    const currentHash = `${startSpan ? lineContentHash(startSpan.text) : "????"}..${endSpan ? lineContentHash(endSpan.text) : "????"}`;
    throw new StaleRangeHashError({
      path: filePath,
      start: parsedStart.lineNumber,
      end: parsedEnd.lineNumber,
      expectedHash: `${parsedStart.hash}..${parsedEnd.hash}`,
      currentRangeHash: currentHash,
      currentLines: hashAnnotatedView(content, Math.max(1, parsedStart.lineNumber - 2), Math.min(spans.length, parsedEnd.lineNumber + 2)),
    });
  }

  const first = spans[resolvedStart - 1]!;
  const last = spans[resolvedEnd - 1]!;
  return {
    startLine: resolvedStart,
    endLine: resolvedEnd,
    startOffset: first.start,
    endOffset: last.end,
  };
}

/**
 * V2 P1.4 model-adaptive edit format routing grounded in Can Bölük's Feb 2026 edit-format study:
 * - DeepSeek & Qwen: `search_replace` primary (DeepSeek scored -8.3 pts with hashline primary vs str_replace)
 * - OpenAI GPT-5/GPT-6/Codex/o3/o4: `apply_patch` primary (post-trained on V4A context hunks)
 * - Claude / Gemini / Grok / others: `str_replace` primary + hash-anchored fallback + <400 LOC full rewrite
 */
export function recommendedEditFormatForModel(modelId: string): ModelEditRouting {
  const id = modelId.trim().toLowerCase();
  if (id.includes("deepseek") || id.includes("qwen")) {
    return { primary: "search_replace", enableHashRangeFallback: true, wholeFileRewriteMaxLines: 400 };
  }
  if (/(?:^|[/:_-])(?:gpt-[56]|codex|o[34])/.test(id)) {
    return { primary: "apply_patch", enableHashRangeFallback: true, wholeFileRewriteMaxLines: 400 };
  }
  return { primary: "str_replace", enableHashRangeFallback: true, wholeFileRewriteMaxLines: 400 };
}
