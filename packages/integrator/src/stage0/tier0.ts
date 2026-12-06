import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SIDECAR_DIR } from "@ef-harness/worker-loop";
import { runGit } from "../merge-queue/git.js";
import { mergePackageManifests } from "./manifest-merge.js";
import { REGISTRY_DIR, stripGeneratedRegion } from "./shared-file-synthesizer.js";

/**
 * Stage 2 Tier-0 fast path, as the pre-step inside `ProjectMergeQueue`. A branch lands at zero
 * model calls when its merge is clean (or every conflict is a kernel-owned file repaired here),
 * sidecar synthesis is conflict-free, the radar is quiet and the regression gate is green.
 */
export type Tier0RejectionReason =
  | "git_merge_conflict"
  | "radar_hits_nonzero"
  | "sidecar_synthesis_conflict"
  | "migration_repair_needed"
  | "affected_verification_failed";

export type Tier0Mode = "tier0_auto" | "tier0_with_findings" | "llm_assisted";

export interface Tier0Receipt {
  readonly featureId: string;
  readonly mode: Tier0Mode;
  readonly rejectionReasons: readonly Tier0RejectionReason[];
  /** Integrator model calls made while staging the batch that landed this feature. */
  readonly integratorModelCalls: number;
  /** Conflicted files settled without a model (barrel, manifest, generated registry). */
  readonly repairedConflictPaths: readonly string[];
  /** Conflicted files left for the integrator model. */
  readonly unresolvedConflictPaths: readonly string[];
  readonly synthesizedPaths: readonly string[];
  readonly radarHits: readonly { readonly ruleId: string; readonly path: string; readonly line: number; readonly severity: string }[];
}

export function classifyTier0(input: {
  readonly integratorModelCalls: number;
  readonly rejectionReasons: readonly Tier0RejectionReason[];
}): Tier0Mode {
  if (input.integratorModelCalls > 0) return "llm_assisted";
  return input.rejectionReasons.length === 0 ? "tier0_auto" : "tier0_with_findings";
}

export interface ConflictRepairResult {
  readonly repaired: readonly string[];
  readonly unresolved: readonly { readonly path: string; readonly reason: string }[];
}

/**
 * Settles conflicted kernel-owned files in a worktree that is mid-merge (`git merge --no-commit`
 * stopped on conflicts). Repaired paths are staged; everything else is left untouched for the
 * integrator model, which then sees only the remaining hunks.
 *
 * - `package.json`: structural three-way merge (dependency maps union, ranges intersect).
 * - a barrel `src/index.ts`: lossless only when the incoming side changed nothing outside the
 *   generated sidecar region; then "ours" is kept and synthesis rewrites the region afterwards.
 * - `.harness/registries/*.json`: fully generated; "ours" is kept and synthesis rewrites it.
 */
export function repairKernelOwnedConflicts(worktree: string, conflicted: readonly string[]): ConflictRepairResult {
  const repaired: string[] = [];
  const unresolved: { path: string; reason: string }[] = [];
  for (const rel of conflicted) {
    const outcome = repairOne(worktree, rel);
    if (outcome === null) {
      const add = runGit(worktree, ["add", "--", rel]);
      if (add.status === 0) repaired.push(rel);
      else unresolved.push({ path: rel, reason: (add.stderr || add.stdout).trim() || "git add failed" });
    } else {
      unresolved.push({ path: rel, reason: outcome });
    }
  }
  return { repaired, unresolved };
}

/** Returns null when the file was repaired in place, or the reason it was not. */
function repairOne(worktree: string, rel: string): string | null {
  const base = stage(worktree, 1, rel);
  const ours = stage(worktree, 2, rel);
  const theirs = stage(worktree, 3, rel);
  if (ours === null || theirs === null) return "deleted on one side";
  const full = path.join(worktree, ...rel.split("/"));
  if (path.posix.basename(rel) === "package.json") {
    const merged = mergePackageManifests(base, ours, theirs);
    if (!merged.ok) return merged.reason;
    writeFileSync(full, merged.text, "utf8");
    return null;
  }
  if (rel.startsWith(`${REGISTRY_DIR}/`) && rel.endsWith(".json")) {
    writeFileSync(full, ours, "utf8");
    return null;
  }
  if (/(^|\/)src\/index\.ts$/.test(rel) && hasSidecars(worktree)) {
    const theirsHand = normalize(stripGeneratedRegion(theirs));
    const baseHand = normalize(stripGeneratedRegion(base ?? ""));
    const oursHand = normalize(stripGeneratedRegion(ours));
    if (theirsHand !== baseHand && theirsHand !== oursHand) return "incoming side edited the barrel outside the generated region";
    writeFileSync(full, ours, "utf8");
    return null;
  }
  return "not a kernel-owned file";
}

function stage(worktree: string, index: 1 | 2 | 3, rel: string): string | null {
  const shown = runGit(worktree, ["show", `:${index}:${rel}`]);
  return shown.status === 0 ? shown.stdout : null;
}

function hasSidecars(worktree: string): boolean {
  return existsSync(path.join(worktree, ...SIDECAR_DIR.split("/")));
}

function normalize(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

/** Reads the given repository-relative text files from a worktree, skipping missing and binary ones. */
export function readWorktreeTexts(worktree: string, files: readonly string[]): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const rel of files) {
    const full = path.join(worktree, ...rel.split("/"));
    if (!existsSync(full)) continue;
    const buffer = readFileSync(full);
    if (buffer.length > 1_000_000 || buffer.includes(0)) continue;
    out.push({ path: rel, text: buffer.toString("utf8") });
  }
  return out;
}
