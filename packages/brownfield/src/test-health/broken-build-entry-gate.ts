import type { BrokenBuildChoice, BrokenBuildGateResult, CommandReceipt } from "./types.js";

const DEFAULT_CHOICES: readonly BrokenBuildChoice[] = [
  "fix_baseline_first",
  "inspect_environment",
  "proceed_scoped_anyway",
];

/**
 * Stops feature work when the untouched baseline cannot compile, build, or typecheck.
 * Lint is a baseline metric, not a gate: a repo that never enforced lint has hundreds of errors,
 * and blocking on them would stop every half-built project at the door. A failed lint run comes
 * back in `advisoryFailures` so the X-Ray and the final audit can still show it.
 */
export class BrokenBuildEntryGate {
  evaluate(preFlight: readonly CommandReceipt[]): BrokenBuildGateResult {
    const order: CommandReceipt["commandId"][] = ["typecheck", "build"];
    for (const commandId of order) {
      const receipt = preFlight.find((r) => r.commandId === commandId);
      if (!receipt) continue;
      if (receipt.exitCode !== 0) {
        const compilerErrors = extractCompilerErrors(receipt.reporterOutput ?? "");
        return {
          blocked: true,
          failedCommand: receipt,
          choices: DEFAULT_CHOICES,
          compilerErrors,
          advisoryFailures: advisoryFailuresOf(preFlight),
        };
      }
    }
    return {
      blocked: false,
      failedCommand: null,
      choices: [],
      compilerErrors: [],
      advisoryFailures: advisoryFailuresOf(preFlight),
    };
  }
}

function advisoryFailuresOf(preFlight: readonly CommandReceipt[]): CommandReceipt[] {
  return preFlight.filter((receipt) => receipt.commandId === "lint" && receipt.exitCode !== 0);
}

function extractCompilerErrors(output: string): string[] {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const errors = lines.filter(
    (l) =>
      /error TS\d+:/i.test(l) ||
      /^error:/i.test(l) ||
      /SyntaxError:/i.test(l) ||
      /Cannot find module/i.test(l),
  );
  return errors.length > 0 ? errors.slice(0, 12) : lines.slice(0, 8);
}