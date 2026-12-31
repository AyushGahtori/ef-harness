import path from "node:path";
import { runGit } from "../feature-integrator/git.js";
import { replaceFiles, tryReadPath } from "../feature-integrator/trees.js";
import { mergePackageManifests } from "./manifest-merge.js";

/**
 * Settles the conflicted package.json files of a `merge-tree` result without a checkout or a model: two branches that each
 * added a package keep both. `tree` is the merge-tree result, `paths` its conflicted files. Files that are not a
 * package.json, or differ in more than a merge of their lists can settle, stay in `remaining`.
 */
export async function resolveManifestConflicts(
  repo: string,
  input: { readonly ours: string; readonly theirs: string; readonly tree: string; readonly paths: readonly string[] },
): Promise<{ readonly tree: string; readonly remaining: readonly string[] }> {
  const manifests = input.paths.filter((file) => path.posix.basename(file) === "package.json");
  if (manifests.length === 0) return { tree: input.tree, remaining: input.paths };
  const found = await runGit({ repo, args: ["merge-base", input.ours, input.theirs] });
  const base = found.status === 0 ? found.stdout.trim() : "";
  const files: { path: string; text: string }[] = [];
  for (const file of manifests) {
    const ours = await tryReadPath(repo, input.ours, file);
    const theirs = await tryReadPath(repo, input.theirs, file);
    if (ours === null || theirs === null) continue;
    const merged = mergePackageManifests(base === "" ? null : await tryReadPath(repo, base, file), ours, theirs);
    if (merged.ok) files.push({ path: file, text: merged.text });
  }
  const settled = new Set(files.map((file) => file.path));
  return {
    tree: files.length === 0 ? input.tree : await replaceFiles(repo, input.tree, files),
    remaining: input.paths.filter((file) => !settled.has(file)),
  };
}
