import { intersectRanges } from "../feature-branches/semver.js";

/**
 * Zero-token package.json repair. Shared manifests are the most common merge-conflict file in
 * parallel builds, and nearly every such conflict is two branches adding different dependencies
 * next to each other. That is a structural merge, not a judgment call.
 */
export const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

export type ManifestMergeResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string };

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * Three-way merge of package.json texts. Every non-dependency key must be settled by the usual
 * rule (unchanged on one side). Dependency maps merge per package; a package both sides changed
 * differently is settled by range intersection, or the merge is refused.
 */
export function mergePackageManifests(base: string | null, ours: string, theirs: string): ManifestMergeResult {
  const parsedOurs = parseObject(ours);
  const parsedTheirs = parseObject(theirs);
  const parsedBase = base === null ? {} : parseObject(base);
  if (!parsedOurs || !parsedTheirs || !parsedBase) return { ok: false, reason: "a side is not a JSON object" };
  const keys = orderedKeys(parsedOurs, parsedTheirs);
  const merged: Record<string, Json> = {};
  for (const key of keys) {
    const isDeps = (DEPENDENCY_SECTIONS as readonly string[]).includes(key);
    const value = isDeps
      ? mergeDependencyMap(key, parsedBase[key], parsedOurs[key], parsedTheirs[key])
      : mergeScalar(key, parsedBase[key], parsedOurs[key], parsedTheirs[key]);
    if (!value.ok) return value;
    if (value.value !== undefined) merged[key] = value.value;
  }
  return { ok: true, text: formatLike(ours, merged) };
}

type Step = { readonly ok: true; readonly value: Json | undefined } | { readonly ok: false; readonly reason: string };

function mergeScalar(key: string, base: Json | undefined, ours: Json | undefined, theirs: Json | undefined): Step {
  if (same(ours, theirs)) return { ok: true, value: ours };
  if (same(theirs, base)) return { ok: true, value: ours };
  if (same(ours, base)) return { ok: true, value: theirs };
  return { ok: false, reason: `both sides changed "${key}"` };
}

function mergeDependencyMap(section: string, base: Json | undefined, ours: Json | undefined, theirs: Json | undefined): Step {
  const b = asStringMap(base);
  const o = asStringMap(ours);
  const t = asStringMap(theirs);
  if (b === null || o === null || t === null) return { ok: false, reason: `${section} is not a name -> range map` };
  if (ours === undefined && theirs === undefined) return { ok: true, value: undefined };
  const names = [...new Set([...Object.keys(o), ...Object.keys(t)])].sort();
  const out: Record<string, string> = {};
  for (const name of names) {
    const bv = b[name];
    const ov = o[name];
    const tv = t[name];
    if (ov === tv) {
      if (ov !== undefined) out[name] = ov;
      continue;
    }
    if (tv === bv) {
      if (ov !== undefined) out[name] = ov;
      continue;
    }
    if (ov === bv) {
      if (tv !== undefined) out[name] = tv;
      continue;
    }
    if (ov === undefined || tv === undefined) {
      return { ok: false, reason: `${section}.${name} removed on one side and changed on the other` };
    }
    // Two tasks each added the package (the base had none): ranges with no overlap settle on the higher minimum.
    const both = intersectRanges(ov, tv) ?? (bv === undefined ? higherMinimum(ov, tv) : null);
    if (both === null) return { ok: false, reason: `${section}.${name} ranges ${ov} and ${tv} do not intersect` };
    out[name] = both;
  }
  return { ok: true, value: out };
}

/** The range whose lowest version is higher; null when either is not a plain `^`, `~`, `>=` or exact range. */
function higherMinimum(left: string, right: string): string | null {
  const lowest = (range: string): number[] | null => {
    const found = /^\s*(?:\^|~|>=|=)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-[\w.-]+)?\s*$/.exec(range);
    return found === null ? null : [1, 2, 3].map((part) => Number(found[part] ?? 0));
  };
  const a = lowest(left);
  const b = lowest(right);
  if (a === null || b === null) return null;
  const difference = a.map((part, index) => part - b[index]!).find((part) => part !== 0) ?? 0;
  return difference >= 0 ? left : right;
}

function parseObject(text: string): Record<string, Json> | null {
  try {
    const parsed = JSON.parse(text) as Json;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function asStringMap(value: Json | undefined): Record<string, string> | null {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") return null;
    out[key] = item;
  }
  return out;
}

function orderedKeys(ours: Record<string, Json>, theirs: Record<string, Json>): string[] {
  const keys = Object.keys(ours);
  for (const key of Object.keys(theirs)) if (!keys.includes(key)) keys.push(key);
  return keys;
}

function same(left: Json | undefined, right: Json | undefined): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Re-serializes with the indentation and final newline of `like`. */
export function formatLike(like: string, value: unknown): string {
  const indentMatch = /^[{[]\r?\n([ \t]+)/.exec(like);
  const indent = indentMatch?.[1] ?? "  ";
  const eol = like.includes("\r\n") ? "\r\n" : "\n";
  const body = JSON.stringify(value, null, indent).replaceAll("\n", eol);
  return like.endsWith("\n") || like.length === 0 ? `${body}${eol}` : body;
}
