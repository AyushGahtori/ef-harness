/**
 * Reads the model's answer to a repair request without ever letting it cost the design (N1).
 * A reply replaces the draft only when it is a complete architecture; some sections are merged into the
 * draft by id; anything else is refused and the draft is kept.
 */
import { JsonPatchError, applyJsonPatch, parsePatchResponse } from "@ef-harness/shared-contracts";

export type RepairOutcome =
  | { readonly kind: "draft"; readonly draft: string }
  | { readonly kind: "failed"; readonly reason: string };

/** Sections a reply must hold before it may replace the whole draft. */
const REQUIRED_SECTIONS = [
  "components",
  "entities",
  "contracts",
  "rules",
  "conventions",
  "env_manifest",
  "risks",
  "topology",
  "stack",
  "auth",
  "feature_map",
  "seams",
  "diagrams",
  "adrs",
  "events",
  "routes",
  "error_envelope",
  "response_convention",
] as const;

const OTHER_SECTIONS = ["rewrites", "flows", "product", "quality_targets", "screens", "operations", "open_questions"] as const;
const SECTIONS = new Set<string>([...REQUIRED_SECTIONS, ...OTHER_SECTIONS]);
const WRAPPERS = ["value", "result", "data", "patch", "architecture", "skeleton", "draft", "output"] as const;

type Doc = Record<string, unknown>;

function isDoc(value: unknown): value is Doc {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tryParse(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
}

/** JSON from a reply that may be fenced or surrounded by prose. A cut-off reply yields null. */
function readJson(raw: string): { value: unknown } | null {
  const trimmed = raw.trim();
  const direct = tryParse(trimmed);
  if (direct) return direct;
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  if (fence?.[1] !== undefined) {
    const fenced = tryParse(fence[1].trim());
    if (fenced) return fenced;
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  return start >= 0 && end > start ? tryParse(trimmed.slice(start, end + 1)) : null;
}

/** Removes `{ok, value}`, `{result}`, `{data}`, `{patch}` and similar wrappers; a lone patch op becomes a list. */
export function unwrapReply(value: unknown): unknown {
  let current = value;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current === "string") {
      const inner = readJson(current);
      if (!inner) return current;
      current = inner.value;
      continue;
    }
    if (!isDoc(current)) return current;
    if (typeof current.op === "string" && typeof current.path === "string") return [current];
    // `operations` is also a section name; only a list under it is a patch.
    if (Array.isArray(current.operations) && Object.keys(current).every((key) => key === "operations" || !SECTIONS.has(key))) {
      current = current.operations;
      continue;
    }
    if (Object.keys(current).some((key) => SECTIONS.has(key))) return current;
    const doc = current;
    const wrapper = WRAPPERS.find((key) => key in doc);
    if (wrapper === undefined) return current;
    current = doc[wrapper];
  }
  return current;
}

/** The unwrapped draft text of a first reply; the reply itself when there is nothing to unwrap. */
export function unwrapDraft(raw: string): string {
  const parsed = readJson(raw);
  if (!parsed) return raw;
  const unwrapped = unwrapReply(parsed.value);
  if (!isDoc(unwrapped) || unwrapped === parsed.value) return raw;
  return JSON.stringify(unwrapped);
}

function featureCount(doc: Doc): number {
  return Array.isArray(doc.feature_map) ? doc.feature_map.length : 0;
}

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  return isDoc(value) && Object.keys(value).length === 0;
}

/** What the next draft would lose compared with the current one; null when nothing is lost. */
function lossReason(before: Doc, after: Doc): string | null {
  if (featureCount(after) < featureCount(before)) {
    return `it has ${String(featureCount(after))} features, the current draft has ${String(featureCount(before))}`;
  }
  const lost = [...SECTIONS].filter(
    (key) => key !== "rewrites" && key !== "open_questions" && !isEmpty(before[key]) && isEmpty(after[key]),
  );
  return lost.length === 0 ? null : `it drops ${lost.join(", ")}`;
}

/** The identity of one list item, so a corrected item replaces its old version and the rest stay. */
function itemKey(item: unknown): string {
  if (!isDoc(item)) return JSON.stringify(item);
  if (typeof item.id === "string") return `id:${item.id.trim()}`;
  if (typeof item.name === "string") return `name:${item.name.trim()}`;
  if (typeof item.route === "string") return `route:${item.route}`;
  if (typeof item.value === "string") return `value:${String(item.kind)}:${item.value}`;
  if (typeof item.question === "string") return `question:${item.question}`;
  return JSON.stringify(item);
}

function mergeList(current: readonly unknown[], incoming: readonly unknown[]): unknown[] {
  const merged = [...current];
  const at = new Map(merged.map((item, index) => [itemKey(item), index]));
  for (const item of incoming) {
    const index = at.get(itemKey(item));
    if (index === undefined) {
      at.set(itemKey(item), merged.length);
      merged.push(item);
    } else {
      const old = merged[index];
      merged[index] = isDoc(old) && isDoc(item) ? { ...old, ...item } : item;
    }
  }
  return merged;
}

function mergeSections(base: Doc, reply: Doc): Doc {
  const merged: Doc = { ...base };
  for (const [key, value] of Object.entries(reply)) {
    if (!SECTIONS.has(key) || isEmpty(value)) continue;
    const current = base[key];
    if (Array.isArray(current) && Array.isArray(value)) merged[key] = mergeList(current, value);
    else if (isDoc(current) && isDoc(value)) merged[key] = { ...current, ...value };
    else merged[key] = value;
  }
  return merged;
}

/** Applies a repair reply to the base draft. The result never has fewer features or sections than the base. */
export function applyRepairResponse(raw: string, baseDraft: string): RepairOutcome {
  const parsed = readJson(raw);
  if (!parsed) return { kind: "failed", reason: "the reply was not complete JSON" };
  const value = unwrapReply(parsed.value);
  const base = tryParse(baseDraft)?.value;

  if (Array.isArray(value)) {
    try {
      const ops = parsePatchResponse(value.flatMap((item) => (Array.isArray(item) ? item : [item])));
      const next = applyJsonPatch(base, ops);
      if (isDoc(base)) {
        const lost = isDoc(next) ? lossReason(base, next) : "it replaces the draft with something else";
        if (lost !== null) return { kind: "failed", reason: `the patch would damage the draft: ${lost}` };
      }
      return { kind: "draft", draft: JSON.stringify(next) };
    } catch (error) {
      const reason = error instanceof JsonPatchError || error instanceof Error ? error.message : String(error);
      return { kind: "failed", reason };
    }
  }

  if (!isDoc(value)) return { kind: "failed", reason: "the reply was neither a patch nor architecture sections" };
  // The honest "I need a decision" exit is passed on as it is.
  if (value.blocked === true) return { kind: "draft", draft: JSON.stringify(value) };
  if (!Object.keys(value).some((key) => SECTIONS.has(key))) {
    return { kind: "failed", reason: "the reply was neither a patch nor architecture sections" };
  }
  const full = value === parsed.value ? raw : JSON.stringify(value);
  if (!isDoc(base)) return { kind: "draft", draft: full };
  if (REQUIRED_SECTIONS.every((key) => key in value)) {
    const lost = lossReason(base, value);
    return lost === null
      ? { kind: "draft", draft: full }
      : { kind: "failed", reason: `the full reply was refused because ${lost}` };
  }
  return { kind: "draft", draft: JSON.stringify(mergeSections(base, value)) };
}
