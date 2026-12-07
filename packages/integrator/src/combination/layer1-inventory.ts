import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  DirtyPatchRecord,
  InventoryScanResult,
  InventoryUnit,
  InventoryUnitClassification,
} from "./types.js";

export interface InventoryScannerOptions {
  readonly repoRoot: string;
  readonly mainBranch?: string;
  readonly integrationBranch?: string;
  readonly branchPrefixes?: readonly string[];
  readonly gitBinary?: string;
  readonly patchOutputDir?: string;
  readonly now?: () => number;
}

interface RefEntry {
  readonly branch: string;
  readonly commitSha: string;
  readonly shortSha: string;
  readonly authorTimestamp: number;
  readonly commitSubject: string;
}

interface WorktreeEntry {
  readonly path: string;
  readonly headSha: string;
  readonly branch: string | null;
  readonly detached: boolean;
}

function execGit(
  gitBin: string,
  cwd: string,
  args: readonly string[],
): { readonly status: number; readonly stdout: string; readonly stderr: string } {
  const res = spawnSync(
    gitBin,
    ["-C", cwd, "-c", "core.autocrlf=false", "-c", "core.quotepath=false", ...args],
    {
      encoding: "utf8",
      windowsHide: true,
      shell: false,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    },
  );
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function extractTaskNumber(branch: string): string {
  const m = /(?:^|\/)(?:task|feat)\/(\d+)(?:-|$)/i.exec(branch);
  if (m && m[1]) return m[1].padStart(3, "0");
  const fallback = /(\d+)/.exec(branch);
  return fallback && fallback[1] ? fallback[1].padStart(3, "0") : branch;
}

function isNonProductHandoffFile(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/");
  return norm.startsWith(".agent-handoffs/") || norm.startsWith(".harness/");
}

function normalizeFsPath(p: string): string {
  return path.resolve(p).replace(/\\/g, "/").toLowerCase();
}

export class WorktreeAndBranchInventoryScanner {
  private readonly gitBin: string;
  private readonly mainBranch: string;
  private readonly integrationBranch: string;
  private readonly branchPrefixes: readonly string[];
  private readonly now: () => number;

  constructor(private readonly options: InventoryScannerOptions) {
    this.gitBin = options.gitBinary ?? "git";
    this.mainBranch = options.mainBranch ?? "main";
    this.integrationBranch = options.integrationBranch ?? "harness/integration";
    this.branchPrefixes = options.branchPrefixes ?? ["refs/heads/task/", "refs/heads/feat/"];
    this.now = options.now ?? Date.now;
  }

  scan(): InventoryScanResult {
    const repoRoot = path.resolve(this.options.repoRoot);
    const mainSha = this.revParse(repoRoot, this.mainBranch);
    const integrationSha = this.tryRevParse(repoRoot, this.integrationBranch) ?? mainSha;

    const refs = this.enumerateRefs(repoRoot);
    const worktrees = this.enumerateWorktrees(repoRoot);
    const worktreeByBranch = new Map<string, WorktreeEntry>();
    for (const wt of worktrees) {
      if (wt.branch) {
        worktreeByBranch.set(wt.branch, wt);
      }
    }

    const patchDir =
      this.options.patchOutputDir ??
      fs.mkdtempSync(path.join(os.tmpdir(), "ef-combo-patches-"));
    fs.mkdirSync(patchDir, { recursive: true });

    const rawEntries: {
      ref: RefEntry;
      taskNumber: string;
      wt: WorktreeEntry | undefined;
      wtMissing: boolean;
      mergedIntoIntegration: boolean;
      changedFiles: string[];
      dirtyFiles: string[];
      patches: DirtyPatchRecord[];
    }[] = [];

    for (const ref of refs) {
      const taskNumber = extractTaskNumber(ref.branch);
      const wt = worktreeByBranch.get(ref.branch);
      const wtMissing = wt ? !fs.existsSync(wt.path) : false;
      const mergedIntoIntegration = this.isAncestor(repoRoot, ref.commitSha, integrationSha);
      const changedFiles = this.diffNameOnly(repoRoot, mainSha, ref.commitSha);

      let dirtyFiles: string[] = [];
      const patches: DirtyPatchRecord[] = [];
      if (wt && !wtMissing) {
        const statusLines = this.porcelainStatus(wt.path);
        dirtyFiles = statusLines.map((l) => l.path);
        if (dirtyFiles.length > 0) {
          const patch = this.captureDirtyPatch(wt.path, ref, taskNumber, statusLines, patchDir);
          if (patch) patches.push(patch);
        }
      }

      rawEntries.push({
        ref,
        taskNumber,
        wt,
        wtMissing,
        mergedIntoIntegration,
        changedFiles,
        dirtyFiles,
        patches,
      });
    }

    const activeProductByTask = new Set<string>();
    for (const entry of rawEntries) {
      const hasProductCommit = entry.changedFiles.some((f) => !isNonProductHandoffFile(f));
      const hasProductDirty = entry.dirtyFiles.some((f) => !isNonProductHandoffFile(f));
      if (hasProductCommit || hasProductDirty) {
        activeProductByTask.add(entry.taskNumber);
      }
    }

    const units: InventoryUnit[] = [];
    const allPatches: DirtyPatchRecord[] = [];
    const exclusions: { unitId: string; taskNumber: string; branch: string; reason: string }[] = [];

    for (const entry of rawEntries) {
      const hasProductCommit = entry.changedFiles.some((f) => !isNonProductHandoffFile(f));
      const hasProductDirty = entry.dirtyFiles.some((f) => !isNonProductHandoffFile(f));
      const hasPeer = activeProductByTask.has(entry.taskNumber);

      let classification: InventoryUnitClassification;
      let excludedReason: string | undefined;

      if (entry.patches.length > 0) {
        classification = "dirty_delta_present";
      } else if (!hasProductCommit && !hasProductDirty && hasPeer) {
        classification = "superseded_empty";
        excludedReason = `0 product file diffs vs ${this.mainBranch} and peer branch exists for task ${entry.taskNumber}`;
      } else if (entry.mergedIntoIntegration) {
        classification = "already_merged";
      } else {
        classification = "active_unmerged";
      }

      const unitId = `unit-${entry.taskNumber}-${entry.ref.shortSha}`;
      for (const p of entry.patches) {
        allPatches.push({ ...p, unitId });
      }

      const unit: InventoryUnit = {
        id: unitId,
        taskNumber: entry.taskNumber,
        branch: entry.ref.branch,
        commitSha: entry.ref.commitSha,
        shortSha: entry.ref.shortSha,
        authorTimestamp: entry.ref.authorTimestamp,
        commitSubject: entry.ref.commitSubject,
        worktreePath: entry.wt ? entry.wt.path : null,
        worktreeMissing: entry.wtMissing,
        detachedHead: entry.wt ? entry.wt.detached : false,
        classification,
        changedFiles: entry.changedFiles,
        dirtyFiles: entry.dirtyFiles,
        dirtyPatchIds: entry.patches.map((p) => p.id),
        ...(excludedReason !== undefined ? { excludedReason } : {}),
      };
      units.push(unit);

      if (classification === "superseded_empty" && excludedReason) {
        exclusions.push({
          unitId,
          taskNumber: entry.taskNumber,
          branch: entry.ref.branch,
          reason: excludedReason,
        });
      }
    }

    return {
      repoRoot,
      mainBranch: this.mainBranch,
      mainSha,
      integrationBranch: this.integrationBranch,
      integrationSha,
      units,
      patches: allPatches,
      exclusions,
      scannedAt: this.now(),
    };
  }

  private revParse(repoRoot: string, ref: string): string {
    const res = execGit(this.gitBin, repoRoot, ["rev-parse", "--verify", ref]);
    if (res.status !== 0) {
      throw new Error(`Failed to rev-parse ${ref} in ${repoRoot}: ${res.stderr}`);
    }
    return res.stdout.trim();
  }

  private tryRevParse(repoRoot: string, ref: string): string | null {
    const res = execGit(this.gitBin, repoRoot, ["rev-parse", "--verify", ref]);
    return res.status === 0 ? res.stdout.trim() : null;
  }

  private isAncestor(repoRoot: string, ancestor: string, descendant: string): boolean {
    return execGit(this.gitBin, repoRoot, ["merge-base", "--is-ancestor", ancestor, descendant]).status === 0;
  }

  private diffNameOnly(repoRoot: string, baseSha: string, tipSha: string): string[] {
    if (baseSha === tipSha) return [];
    const res = execGit(this.gitBin, repoRoot, ["diff", "--name-only", `${baseSha}...${tipSha}`]);
    if (res.status !== 0) return [];
    return res.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  private enumerateRefs(repoRoot: string): RefEntry[] {
    const fmt = "%(refname:short)%09%(objectname)%09%(objectname:short)%09%(committerdate:unix)%09%(subject)";
    const res = execGit(this.gitBin, repoRoot, [
      "for-each-ref",
      `--format=${fmt}`,
      ...this.branchPrefixes,
    ]);
    if (res.status !== 0) return [];
    const entries: RefEntry[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split("\t");
      const branch = parts[0] ?? "";
      const commitSha = parts[1] ?? "";
      const shortSha = parts[2] ?? "";
      const ts = Number.parseInt(parts[3] ?? "0", 10);
      const subject = parts.slice(4).join("\t");
      if (branch && commitSha) {
        entries.push({
          branch,
          commitSha,
          shortSha,
          authorTimestamp: Number.isFinite(ts) ? ts * 1000 : 0,
          commitSubject: subject,
        });
      }
    }
    return entries.sort((a, b) => a.branch.localeCompare(b.branch));
  }

  private enumerateWorktrees(repoRoot: string): WorktreeEntry[] {
    const res = execGit(this.gitBin, repoRoot, ["worktree", "list", "--porcelain"]);
    if (res.status !== 0) return [];
    const out: WorktreeEntry[] = [];
    let currentPath: string | null = null;
    let currentHead = "";
    let currentBranch: string | null = null;
    let detached = false;

    const flush = () => {
      if (currentPath) {
        out.push({
          path: currentPath,
          headSha: currentHead,
          branch: currentBranch,
          detached,
        });
      }
      currentPath = null;
      currentHead = "";
      currentBranch = null;
      detached = false;
    };

    for (const rawLine of res.stdout.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (line === "") {
        flush();
        continue;
      }
      if (line.startsWith("worktree ")) {
        currentPath = line.slice("worktree ".length).trim();
      } else if (line.startsWith("HEAD ")) {
        currentHead = line.slice("HEAD ".length).trim();
      } else if (line.startsWith("branch ")) {
        const fullRef = line.slice("branch ".length).trim();
        currentBranch = fullRef.replace(/^refs\/heads\//, "");
      } else if (line === "detached") {
        detached = true;
      }
    }
    flush();

    const rootNorm = normalizeFsPath(repoRoot);
    return out.filter((wt) => normalizeFsPath(wt.path) !== rootNorm || wt.branch !== this.mainBranch);
  }

  private porcelainStatus(wtPath: string): { readonly code: string; readonly path: string }[] {
    const res = execGit(this.gitBin, wtPath, ["status", "--porcelain=v1", "-uall"]);
    if (res.status !== 0) return [];
    const rows: { readonly code: string; readonly path: string }[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const code = line.slice(0, 2);
      const filePart = line.slice(3).trim();
      const arrowIdx = filePart.indexOf(" -> ");
      const rel = arrowIdx >= 0 ? filePart.slice(arrowIdx + 4) : filePart;
      if (rel.startsWith("node_modules/") || rel.startsWith("dist/")) continue;
      rows.push({ code, path: rel });
    }
    return rows;
  }

  private captureDirtyPatch(
    wtPath: string,
    ref: RefEntry,
    taskNumber: string,
    statusLines: readonly { readonly code: string; readonly path: string }[],
    patchDir: string,
  ): DirtyPatchRecord | null {
    const patchFile = path.join(patchDir, `task-${taskNumber}-${ref.shortSha}.patch`);
    const diffRes = execGit(this.gitBin, wtPath, ["diff", "HEAD", "--binary", `--output=${patchFile}`]);
    if (diffRes.status !== 0) return null;

    let patchBytes: Uint8Array = fs.existsSync(patchFile)
      ? fs.readFileSync(patchFile)
      : new Uint8Array(0);

    const untrackedFiles = statusLines
      .filter((s) => s.code === "??")
      .map((s) => s.path);

    if (patchBytes.length === 0 && untrackedFiles.length === 0) {
      return null;
    }

    if (untrackedFiles.length > 0) {
      const syntheticChunks: Buffer[] = [Buffer.from(patchBytes)];
      for (const rel of untrackedFiles) {
        const abs = path.join(wtPath, rel);
        if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) continue;
        const content = fs.readFileSync(abs);
        const lines = content.toString("utf8").split(/\r?\n/);
        const body = lines.map((l) => `+${l}`).join("\n");
        const header = [
          `diff --git a/${rel} b/${rel}`,
          "new file mode 100644",
          "--- /dev/null",
          `+++ b/${rel}`,
          `@@ -0,0 +1,${lines.length} @@`,
          body,
          "",
        ].join("\n");
        syntheticChunks.push(Buffer.from(header, "utf8"));
      }
      patchBytes = Buffer.concat(syntheticChunks);
      fs.writeFileSync(patchFile, patchBytes);
    }

    const digest = sha256Bytes(patchBytes);
    return {
      id: `patch-${taskNumber}-${digest.slice(0, 12)}`,
      unitId: `unit-${taskNumber}-${ref.shortSha}`,
      taskNumber,
      branch: ref.branch,
      worktreePath: wtPath,
      sha256: digest,
      patchBytes,
      patchPath: patchFile,
      untrackedFiles,
      applyStatus: "pending",
    };
  }
}
