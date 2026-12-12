import fs from "node:fs";
import path from "node:path";

/**
 * Live draft files. Every artifact a planning stage produces is written to `.ef-harness/draft/` the moment it exists, so
 * the person watches the work appear (spec, architecture, each feature, each task page) instead of waiting for the
 * final plan pack. When planning succeeds the final pack replaces the drafts and this folder is removed; when it stops,
 * the drafts stay as the record of what was done.
 *
 * Costs no model tokens: every file is a plain rendering of data a stage already holds in memory. A file whose text did
 * not change is not written again, so re-running a stage or a repair pass touches only what changed.
 */

const DRAFT_DIR = path.join(".ef-harness", "draft");
const LINE_MAX = 280;

interface SpecLike {
  readonly title?: string;
  readonly requirements: readonly { readonly id: string; readonly text: string; readonly earsText?: string; readonly featureId?: string }[];
  readonly cells: readonly { readonly cellId: string; readonly matrixId?: string; readonly title?: string; readonly earsText?: string | null; readonly disposition?: string }[];
  readonly rules: readonly { readonly id: string; readonly matrixId?: string; readonly text: string }[];
}

interface ArchitectureLike {
  readonly nodes: readonly { readonly id: string; readonly kind: string; readonly title: string; readonly text: string; readonly status: string }[];
  readonly edges: readonly { readonly src: string; readonly type: string; readonly dst: string }[];
}

export interface DraftTask {
  readonly id: string;
  /** The task's goal sentence: the feature plan has no separate title. */
  readonly goal: string;
  readonly level?: string;
  readonly files?: readonly string[];
  readonly dependsOn?: readonly string[];
}

export interface DraftFeaturePlan {
  readonly featureId: string;
  readonly tasks: readonly DraftTask[];
  readonly integration: DraftTask;
}

export interface DraftTaskDetail {
  readonly scope_steps: readonly { readonly title: string; readonly file: string; readonly detail: string }[];
  readonly edge_cases: readonly { readonly case: string; readonly handling: string }[];
  readonly invariants: readonly { readonly name: string; readonly rule: string; readonly source_id: string }[];
  readonly exports: readonly { readonly name: string; readonly kind: string; readonly signature: string }[];
  readonly handoff_to: readonly { readonly task: string; readonly what: string }[];
  readonly acceptance: string;
}

const oneLine = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > LINE_MAX ? `${flat.slice(0, LINE_MAX - 1)}…` : flat;
};

const safeName = (text: string): string => text.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "item";

/** Lines grouped under a heading per key, keys in first-seen order. */
function grouped<T>(items: readonly T[], keyOf: (item: T) => string, lineOf: (item: T) => string): string {
  const groups = new Map<string, string[]>();
  for (const item of items) {
    const key = keyOf(item);
    let lines = groups.get(key);
    if (!lines) groups.set(key, (lines = []));
    lines.push(`- ${lineOf(item)}`);
  }
  return [...groups].map(([key, lines]) => `## ${key} (${String(lines.length)})\n\n${lines.join("\n")}`).join("\n\n");
}

export class DraftFiles {
  /** The text last written per file, so an unchanged file is never rewritten. */
  private readonly written = new Map<string, string>();

  constructor(private readonly workspaceDir: string) {}

  get dir(): string {
    return path.join(this.workspaceDir, DRAFT_DIR);
  }

  /** Writes one file under the draft folder. Never throws: a draft that cannot be written must not stop planning. */
  private write(relative: string, text: string): void {
    const absolute = path.join(this.dir, relative);
    // Same text and still on disk: nothing to do. A file the person deleted is written again.
    if (this.written.get(relative) === text && fs.existsSync(absolute)) return;
    try {
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, text, "utf8");
      this.written.set(relative, text);
      this.ensureReadme();
    } catch {
      // The pipeline's own checkpoint holds the data; the draft is a view of it.
    }
  }

  private ensureReadme(): void {
    if (this.written.has("README.md")) return;
    this.written.set("README.md", "");
    try {
      fs.writeFileSync(
        path.join(this.dir, "README.md"),
        "# Draft files\n\nEF writes these as it thinks: the spec, the architecture, each feature and each task page.\nWhen planning succeeds, the final plan replaces them and this folder is removed.\nIf planning stops, they stay here as a record of the work done so far.\n",
        "utf8",
      );
    } catch {
      // See write().
    }
  }

  /** The expanded spec: requirements, cells and rules, one file each. */
  specification(spec: SpecLike): void {
    this.write(
      "spec/requirements.md",
      `# Requirements (${String(spec.requirements.length)})\n\n${grouped(spec.requirements, (r) => r.featureId ?? "project", (r) => `\`${r.id}\` ${oneLine(r.earsText ?? r.text)}`)}\n`,
    );
    this.write(
      "spec/cells.md",
      `# Cells (${String(spec.cells.length)})\n\n${grouped(spec.cells, (c) => c.matrixId ?? "cells", (c) => `${oneLine(c.title ?? c.cellId)}${c.disposition ? ` [${c.disposition}]` : ""}${c.earsText ? `: ${oneLine(c.earsText)}` : ""}`)}\n`,
    );
    this.write(
      "spec/rules.md",
      `# Rules (${String(spec.rules.length)})\n\n${grouped(spec.rules, (r) => r.matrixId ?? "rules", (r) => oneLine(r.text))}\n`,
    );
  }

  /** The architecture: every node by kind, and every edge. */
  architecture(architecture: ArchitectureLike): void {
    const nodes = architecture.nodes.filter((node) => node.status === "active");
    this.write(
      "architecture/nodes.md",
      `# Architecture nodes (${String(nodes.length)})\n\n${grouped(nodes, (n) => n.kind, (n) => `**${oneLine(n.title)}** (\`${n.id}\`)${n.text && n.text !== n.title ? `: ${oneLine(n.text)}` : ""}`)}\n`,
    );
    this.write(
      "architecture/edges.md",
      `# Architecture edges (${String(architecture.edges.length)})\n\n${grouped(architecture.edges, (e) => e.type, (e) => `\`${e.src}\` → \`${e.dst}\``)}\n`,
    );
  }

  /** One feature's plan: its tasks, files and order. Written when the feature is planned. */
  feature(plan: DraftFeaturePlan): void {
    const row = (task: DraftTask): string =>
      `- **${oneLine(task.goal)}** (\`${task.id}\`)${task.level ? ` · ${task.level}` : ""}${task.dependsOn?.length ? ` · after ${task.dependsOn.map((id) => `\`${id}\``).join(", ")}` : ""}${task.files?.length ? `\n  - files: ${task.files.map((file) => `\`${file}\``).join(", ")}` : ""}`;
    const tasks = [...plan.tasks, plan.integration];
    this.write(`features/${safeName(plan.featureId)}.md`, `# ${plan.featureId} (${String(tasks.length)} tasks)\n\n${tasks.map(row).join("\n")}\n`);
    this.pruneTasks(plan.featureId, new Set(tasks.map((task) => safeName(task.id))));
  }

  /** A re-planned feature has new task ids: the pages of tasks it no longer has are removed, never the ones it still has. */
  private pruneTasks(featureId: string, keep: ReadonlySet<string>): void {
    const folder = `tasks/${safeName(featureId)}`;
    try {
      for (const name of fs.readdirSync(path.join(this.dir, folder))) {
        if (!name.endsWith(".md") || keep.has(name.slice(0, -3))) continue;
        fs.rmSync(path.join(this.dir, folder, name), { force: true });
        this.written.delete(`${folder}/${name}`);
      }
    } catch {
      // No folder yet: nothing to prune.
    }
  }

  /**
   * A stage that runs again makes what came after it stale. `spec` removes every draft; `architecture` removes the
   * architecture, the features and the tasks but keeps the spec.
   */
  reset(from: "spec" | "architecture"): void {
    const stale = from === "spec" ? ["spec", "architecture", "features", "tasks"] : ["architecture", "features", "tasks"];
    for (const folder of stale) {
      try {
        fs.rmSync(path.join(this.dir, folder), { recursive: true, force: true });
      } catch {
        // A leftover folder is rewritten or pruned later.
      }
    }
    for (const key of [...this.written.keys()]) if (stale.some((folder) => key.startsWith(`${folder}/`))) this.written.delete(key);
  }

  /** One task's page, written the moment its detail is authored. */
  task(task: { readonly id: string; readonly title: string; readonly featureId: string }, detail: DraftTaskDetail): void {
    const section = (heading: string, lines: readonly string[]): string => (lines.length > 0 ? `\n## ${heading}\n\n${lines.join("\n")}\n` : "");
    const text =
      `# ${oneLine(task.title)}\n\n\`${task.id}\` · ${task.featureId}\n` +
      section("Steps", detail.scope_steps.map((step, index) => `${String(index + 1)}. **${oneLine(step.title)}** (\`${step.file}\`): ${oneLine(step.detail)}`)) +
      section("Edge cases", detail.edge_cases.map((item) => `- ${oneLine(item.case)} → ${oneLine(item.handling)}`)) +
      section("Invariants", detail.invariants.map((item) => `- **${oneLine(item.name)}**: ${oneLine(item.rule)} (\`${item.source_id}\`)`)) +
      section("Exports", detail.exports.map((item) => `- \`${item.signature}\` (${item.kind})`)) +
      section("Hands off to", detail.handoff_to.map((item) => `- \`${item.task}\`: ${oneLine(item.what)}`)) +
      `\n## Acceptance\n\n${detail.acceptance}\n`;
    this.write(`tasks/${safeName(task.featureId)}/${safeName(task.id)}.md`, text);
  }

  /** Removes every draft: the final plan pack has replaced them. */
  clear(): void {
    try {
      fs.rmSync(this.dir, { recursive: true, force: true });
    } catch {
      // A leftover folder is harmless; the next run rewrites it.
    }
    this.written.clear();
  }
}

const BY_DIRECTORY = new Map<string, DraftFiles>();

/** One writer per project folder, so every stage shares what was already written. */
export function draftFiles(workspaceDir: string): DraftFiles {
  let files = BY_DIRECTORY.get(workspaceDir);
  if (!files) BY_DIRECTORY.set(workspaceDir, (files = new DraftFiles(workspaceDir)));
  return files;
}
