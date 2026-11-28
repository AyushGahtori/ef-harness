import type { CodemodBackendPort, SandboxedRunnerPort } from "./ports.js";
import type { CodemodPlanStep, CodemodRunResult } from "./types.js";
import { CODEMOD_SANDBOX_TIMEOUT_MS } from "./types.js";

export type DeterministicCodemodRunnerOptions = {
  readonly sandbox: SandboxedRunnerPort;
  readonly codemods: CodemodBackendPort;
  readonly timeoutMs?: number;
};

export type TsMorphRenameInput = {
  readonly projectRoot: string;
  readonly oldName: string;
  readonly newName: string;
  readonly fileGlobs: readonly string[];
  readonly dryRun: boolean;
};

const UNTOUCHED = {
  filesChanged: 0,
  linesAdded: 0,
  linesRemoved: 0,
  samplePaths: [],
} as const;

export class DeterministicCodemodRunner {
  private readonly sandbox: SandboxedRunnerPort;
  private readonly codemods: CodemodBackendPort;
  private readonly timeoutMs: number;

  constructor(options: DeterministicCodemodRunnerOptions) {
    this.sandbox = options.sandbox;
    this.codemods = options.codemods;
    this.timeoutMs = options.timeoutMs ?? CODEMOD_SANDBOX_TIMEOUT_MS;
  }

  async runStep(projectRoot: string, step: CodemodPlanStep): Promise<CodemodRunResult> {
    const refused = await this.enterSandbox(projectRoot);
    if (refused) return refused;
    if (step.engine === "jscodeshift") return this.runJscodeshift(projectRoot, step);
    if (step.engine === "ts-morph") {
      const rename = parseTsMorphRenameRule(step);
      return this.finishDryRun(
        step.dryRun,
        await this.codemods.runTsMorphRename({
          projectRoot,
          oldName: rename.oldName,
          newName: rename.newName,
          fileGlobs: step.scopeGlobs.filter((glob) => !glob.startsWith("rename:")),
          dryRun: step.dryRun,
        }),
      );
    }
    const rule = step.scopeGlobs.find((glob) => glob.includes("pattern:")) ?? step.scopeGlobs[0] ?? "";
    return this.finishDryRun(
      step.dryRun,
      await this.codemods.runAstGrepRule({
        projectRoot,
        ruleYaml: rule,
        dryRun: step.dryRun,
      }),
    );
  }

  async runTsMorphRename(input: TsMorphRenameInput): Promise<CodemodRunResult> {
    const refused = await this.enterSandbox(input.projectRoot);
    if (refused) return refused;
    return this.finishDryRun(input.dryRun, await this.codemods.runTsMorphRename(input));
  }

  private async enterSandbox(projectRoot: string): Promise<CodemodRunResult | null> {
    try {
      const result = await this.sandbox.run(projectRoot, process.execPath, ["-e", "process.exit(0)"], this.timeoutMs);
      if (result.exitCode !== 0) {
        return {
          ok: false,
          reason: "sandbox_error",
          detail: result.stderr || result.stdout || "codemod sandbox refused the worker",
        };
      }
      return null;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { ok: false, reason: "sandbox_error", detail };
    }
  }

  private async runJscodeshift(projectRoot: string, step: CodemodPlanStep): Promise<CodemodRunResult> {
    if (step.dryRun) {
      return { ok: true, preview: UNTOUCHED, applied: false };
    }
    const script = step.scopeGlobs[0] ?? "noop.js";
    const result = await this.sandbox.run(projectRoot, "node", [script], this.timeoutMs);
    if (result.exitCode !== 0) {
      return {
        ok: false,
        reason: "syntax_error",
        detail: result.stderr || result.stdout || `exit ${result.exitCode}`,
      };
    }
    return { ok: true, preview: UNTOUCHED, applied: true };
  }

  private finishDryRun(dryRun: boolean, result: CodemodRunResult): CodemodRunResult {
    if (dryRun && result.ok && result.applied) {
      return { ok: false, reason: "sandbox_error", detail: "dry run applied a codemod" };
    }
    return result;
  }
}

function parseTsMorphRenameRule(step: CodemodPlanStep): { oldName: string; newName: string } {
  const meta = step.scopeGlobs.find((glob) => glob.startsWith("rename:"));
  if (!meta) {
    throw new Error("ts-morph step requires rename:old->new metadata glob");
  }
  const body = meta.slice("rename:".length);
  const arrow = body.indexOf("->");
  if (arrow < 0) {
    throw new Error("ts-morph rename metadata must look like rename:Old->New");
  }
  return { oldName: body.slice(0, arrow), newName: body.slice(arrow + 2) };
}
