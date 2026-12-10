import { spawnSync } from "node:child_process";
import { SandboxTierSelector, type SandboxTierProvider } from "@ef-harness/sandbox";
import type { EnforcingSandbox } from "../../src/execution/host-sandbox.js";

/**
 * Test seam: a Tier D host double, the same shape the sandbox and integrator tests use. This Windows host has no
 * real A/B/D tier for the daemon, and the production selector holds instead of running unsandboxed. Injecting this
 * selector through `createCheckSandbox({ isolation })` or `BuildCoordinator.sandboxChoice` lets behavioral checks run
 * their commands on the host while the engine still reports a real tier ("D") rather than an unsandboxed bypass.
 */
export const TIER_D_DOUBLE_PROVIDER_TITLE = "host command test double";

export function hostCommandSandboxChoice(): EnforcingSandbox {
  const provider: SandboxTierProvider = {
    tier: "D",
    capabilities: { fileWritesEnforced: true, secretReadsDenied: false, networkEnforced: true, requiresAdmin: false },
    async probe() {
      return { tier: "D", available: true, requiresAdmin: false, capabilities: this.capabilities };
    },
    async acquireWarmInstance(spec) {
      return { id: `double-${spec.attemptId}`, tier: "D", worktreePath: spec.worktreePath, tempPath: spec.tempPath };
    },
    async executeCommand(instance, command) {
      const shell = process.platform === "win32" && /.(cmd|bat)$/i.test(command.executable);
      const result = spawnSync(command.executable, [...command.args], {
        cwd: instance.worktreePath,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        shell,
        timeout: command.timeoutMs,
        windowsHide: true,
      });
      const timedOut = result.error !== undefined && (result.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
      return { exitCode: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "", timedOut };
    },
    async spawnWrappedProcess() {
      throw new Error("the host command double does not spawn wrapped processes");
    },
    async disposeInstance() {},
  };
  const selector = new SandboxTierSelector({
    providers: { tierD: provider },
    settings: { pinTierDForLinuxParity: false },
  });
  return { selector, tier: "D", provider: TIER_D_DOUBLE_PROVIDER_TITLE };
}
