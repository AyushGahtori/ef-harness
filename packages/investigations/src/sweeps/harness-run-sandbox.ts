import { HarnessRunEngine, SandboxTierHoldError } from "@ef-harness/sandbox";
import type { SandboxedRunnerPort } from "./ports.js";

export class HarnessRunSandbox implements SandboxedRunnerPort {
  constructor(
    private readonly engine: HarnessRunEngine,
    private readonly attemptId: string,
  ) {}

  async run(
    cwd: string,
    command: string,
    args: readonly string[],
    timeoutMs: number,
  ): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
    try {
      const result = await this.engine.executeSandboxedCommand({
        attemptId: this.attemptId,
        worktreePath: cwd,
        command: [command, ...args],
        timeoutMs,
      });
      return {
        exitCode: result.exitCode,
        stdout: result.stdoutSummary,
        stderr: result.stderrSummary,
      };
    } catch (error) {
      if (error instanceof SandboxTierHoldError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return { exitCode: 1, stdout: "", stderr: message };
    }
  }
}
