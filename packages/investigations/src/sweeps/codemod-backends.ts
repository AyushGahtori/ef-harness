import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Lang, parse } from "@ast-grep/napi";
import type { SourceFile } from "ts-morph";
import type { CodemodBackendPort } from "./ports.js";
import type { CodemodDiffPreview, CodemodRunResult } from "./types.js";

const EMPTY_PREVIEW: CodemodDiffPreview = {
  filesChanged: 0,
  linesAdded: 0,
  linesRemoved: 0,
  samplePaths: [],
};

export function createProductionCodemodBackend(): CodemodBackendPort {
  return {
    runTsMorphRename: (input) => runTsMorphRename(input),
    runAstGrepRule: (input) => runAstGrepRule(input),
  };
}

async function runTsMorphRename(input: {
  readonly projectRoot: string;
  readonly oldName: string;
  readonly newName: string;
  readonly fileGlobs: readonly string[];
  readonly dryRun: boolean;
}): Promise<CodemodRunResult> {
  try {
    // Loaded on first use: ts-morph and its own TypeScript cost over half a second at every backend start.
    const { Project } = await import("ts-morph");
    const project = new Project({ skipAddingFilesFromTsConfig: true });
    const patterns =
      input.fileGlobs.length > 0
        ? input.fileGlobs
            .filter((glob) => !glob.startsWith("rename:"))
            .map((glob) => path.join(input.projectRoot, glob))
        : [path.join(input.projectRoot, "**/*.ts")];
    project.addSourceFilesAtPaths(patterns.length > 0 ? patterns : [path.join(input.projectRoot, "**/*.ts")]);
    let filesChanged = 0;
    let linesAdded = 0;
    let linesRemoved = 0;
    const samplePaths: string[] = [];
    for (const source of project.getSourceFiles()) {
      const before = source.getText();
      const touched = renameFunctions(source, input.oldName, input.newName);
      const after = source.getText();
      if (!touched || before === after) continue;
      filesChanged += 1;
      samplePaths.push(path.relative(input.projectRoot, source.getFilePath()).replaceAll("\\", "/"));
      linesAdded += Math.max(0, after.split("\n").length - before.split("\n").length);
      linesRemoved += Math.max(0, before.split("\n").length - after.split("\n").length);
      if (input.dryRun) source.replaceWithText(before);
    }
    if (!input.dryRun) await project.save();
    return {
      ok: true,
      preview: {
        filesChanged,
        linesAdded,
        linesRemoved,
        samplePaths: Object.freeze(samplePaths.slice(0, 5)),
      },
      applied: !input.dryRun,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: "sandbox_error", detail };
  }
}

function renameFunctions(source: SourceFile, oldName: string, newName: string): boolean {
  let touched = false;
  const named = source.getFunction(oldName);
  if (named) {
    named.rename(newName);
    touched = true;
  }
  for (const fn of source.getFunctions()) {
    if (fn.getName() === oldName) {
      fn.rename(newName);
      touched = true;
    }
  }
  return touched;
}

async function runAstGrepRule(input: {
  readonly projectRoot: string;
  readonly ruleYaml: string;
  readonly dryRun: boolean;
}): Promise<CodemodRunResult> {
  const pattern = patternFromRule(input.ruleYaml);
  if (pattern.length === 0) {
    return { ok: false, reason: "syntax_error", detail: "ast-grep rule has no pattern" };
  }
  try {
    let filesChanged = 0;
    const samplePaths: string[] = [];
    for (const file of listTypeScriptFiles(input.projectRoot)) {
      const before = readFileSync(file, "utf8");
      const root = parse(Lang.TypeScript, before).root();
      const matches = root.findAll(pattern);
      if (matches.length === 0) continue;
      filesChanged += 1;
      samplePaths.push(path.relative(input.projectRoot, file).replaceAll("\\", "/"));
      if (!input.dryRun) {
        const next = root.commitEdits(matches.map((match) => match.replace(pattern)));
        if (next !== before) writeFileSync(file, next, "utf8");
      }
    }
    return {
      ok: true,
      preview: {
        filesChanged,
        linesAdded: 0,
        linesRemoved: 0,
        samplePaths: Object.freeze(samplePaths.slice(0, 5)),
      },
      applied: !input.dryRun && filesChanged > 0,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: "syntax_error", detail };
  }
}

function patternFromRule(ruleYaml: string): string {
  const line = ruleYaml.split("\n").find((row) => row.trim().startsWith("pattern:"));
  if (!line) return ruleYaml.trim();
  return line
    .slice(line.indexOf(":") + 1)
    .trim()
    .replace(/^["']|["']$/g, "");
}

function listTypeScriptFiles(root: string): string[] {
  const out: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir) continue;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
      const full = path.join(dir, name);
      let isDirectory = false;
      try {
        isDirectory = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDirectory) stack.push(full);
      else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) out.push(full);
    }
  }
  return out;
}

export { EMPTY_PREVIEW };
