import fs from "node:fs";
import path from "node:path";
import type { MergeOutcome, WorkspacePort } from "../../src/sequential-runner/workspace-port.js";

interface FakeCommit {
  readonly sha: string;
  readonly parent: string | null;
  readonly subject: string;
  readonly files: ReadonlyMap<string, string>;
  readonly paths: readonly string[];
}

/**
 * An in-memory WorkspacePort for fast tests. Commits are full snapshots with a parent, refs are a map, and a checkout is a
 * real folder the worker can write into, so the runner's logic runs without spawning git. Land is a fast-forward and
 * refuses a moved branch. A feature listed in `conflicting` refuses to merge into integration.
 */
export class FakeWorkspace implements WorkspacePort {
  readonly conflicting = new Set<string>();
  private readonly commits = new Map<string, FakeCommit>();
  private readonly refs = new Map<string, string>();
  private readonly slots = new Map<string, { base: string }>();
  private counter = 0;

  constructor(private readonly root: string) {
    const initial = this.addCommit(null, new Map(), []);
    this.refs.set("main", initial);
    this.refs.set("harness/integration", initial);
  }

  branch(name: string, from: string): void {
    this.refs.set(name, this.head(from));
  }

  head(ref: string): string {
    const sha = this.refs.get(ref) ?? (this.commits.has(ref) ? ref : undefined);
    if (sha === undefined) throw new Error(`unknown ref ${ref}`);
    return sha;
  }

  async checkout(ref: string, slotName: string): Promise<string> {
    const sha = this.head(ref);
    const dir = path.join(this.root, "slots", slotName);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const [file, content] of this.commitOf(sha).files) {
      const target = path.join(dir, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, "utf8");
    }
    this.slots.set(dir, { base: sha });
    return dir;
  }

  commitAll(slot: string, message: string): string | null {
    const info = this.slots.get(slot);
    if (!info) throw new Error(`no checkout at ${slot}`);
    const parent = this.commitOf(info.base);
    const files = readTree(slot);
    const paths = [...new Set([...files.keys(), ...parent.files.keys()])].filter(
      (file) => files.get(file) !== parent.files.get(file),
    );
    if (paths.length === 0) return null;
    const sha = this.addCommit(info.base, files, paths.sort(), message);
    info.base = sha;
    return sha;
  }

  changedPaths(sha: string): string[] {
    return [...this.commitOf(sha).paths];
  }

  showPatch(sha: string): string {
    const commit = this.commitOf(sha);
    // A unified-diff shape: each added line carries a leading plus, as git prints it.
    return commit.paths
      .map((file) => {
        const lines = (commit.files.get(file) ?? "").split("\n");
        const body = lines.map((line) => `+${line}`).join("\n");
        return `diff --git a/${file} b/${file}\nnew file mode 100644\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${body}\n`;
      })
      .join("");
  }

  land(branch: string, candidateSha: string, message: string): MergeOutcome {
    const current = this.head(branch);
    const candidate = this.commitOf(candidateSha);
    if (candidate.parent !== current) return { ok: false, message: "branch moved before land" };
    const sha = this.addCommit(current, candidate.files, candidate.paths, message);
    this.refs.set(branch, sha);
    return { ok: true, sha, previous: current };
  }

  mergeIntoIntegration(featureBranch: string): MergeOutcome {
    if (this.conflicting.has(featureBranch)) return { ok: false, message: `merge conflict in ${featureBranch}` };
    const previous = this.head("harness/integration");
    const feature = this.commitOf(this.head(featureBranch));
    const base = this.commitOf(previous);
    const files = new Map([...base.files, ...feature.files]);
    const paths = [...new Set([...files.keys(), ...base.files.keys()])].filter(
      (file) => files.get(file) !== base.files.get(file),
    );
    const sha = this.addCommit(previous, files, paths.sort(), `integrate ${featureBranch}`);
    this.refs.set("harness/integration", sha);
    return { ok: true, sha, previous };
  }

  point(ref: string, sha: string): void {
    this.refs.set(ref, sha);
  }

  removeSlot(slot: string): void {
    if (!slot) return;
    this.slots.delete(slot);
    fs.rmSync(slot, { recursive: true, force: true });
  }

  rollback(branch: string, previous: string, current: string): boolean {
    if (this.refs.get(branch) !== current) return false;
    this.refs.set(branch, previous);
    return true;
  }

  /** Commit subjects reachable from `ref`, newest first. */
  logSubjects(ref: string): string[] {
    const subjects: string[] = [];
    let cursor: string | null = this.head(ref);
    while (cursor !== null) {
      const commit: FakeCommit = this.commitOf(cursor);
      subjects.push(commit.subject);
      cursor = commit.parent;
    }
    return subjects;
  }

  /** The repository is never written to in this fake, so it is always clean. Slots are checked by the runner itself. */
  porcelain(): string {
    return "";
  }

  private addCommit(
    parent: string | null,
    files: ReadonlyMap<string, string>,
    paths: readonly string[],
    subject = "",
  ): string {
    this.counter += 1;
    const sha = this.counter.toString(16).padStart(40, "0");
    this.commits.set(sha, { sha, parent, subject, files: new Map(files), paths });
    return sha;
  }

  private commitOf(sha: string): FakeCommit {
    const commit = this.commits.get(sha);
    if (!commit) throw new Error(`unknown commit ${sha}`);
    return commit;
  }
}

function readTree(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.set(path.relative(root, full).split(path.sep).join("/"), fs.readFileSync(full, "utf8"));
    }
  };
  walk(root);
  return files;
}
