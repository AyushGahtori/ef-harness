import os from "node:os";
import {
  TierAMxcProvider,
  createMemoryAuditLog as createTierAAuditLog,
  createMemoryGovernor as createTierAGovernor,
  createMemoryJobManager as createTierAJobManager,
  createTierAMxcProvider,
  type SandboxInstance as TierAInstance,
  type SandboxLaunchSpec as TierALaunchSpec,
} from "../tier-a-mxc/index.js";
import {
  DEFAULT_OFFLINE_SID,
  EmptySlotAclManager,
  MemoryAuditLog as TierBMemoryAuditLog,
  MemoryGovernor as TierBMemoryGovernor,
  MemoryJobManager as TierBMemoryJobManager,
  MemorySecretProtector,
  RecordingAclPort,
  RefusingLogonExecutor,
  RefusingScriptRunner,
  TierBAdminProvisioner,
  TierBSandboxUsersProvider,
  createTierBSandboxUsersProvider,
  readWindowsTierBInspector,
  type SandboxInstance as TierBInstance,
  type SandboxLaunchSpec as TierBLaunchSpec,
} from "../tier-b-users/index.js";
import { SandboxTierSelector } from "./selector.js";
import { sharedTierCBroker, type TierCBrokerApi } from "./tier-c-broker.js";
import { TierCRestrictedTokenProvider } from "./tier-c-provider.js";
import { TierDContainerProvider } from "./tier-d-provider.js";
import type {
  CommandResult,
  CommandSpec,
  PathClass,
  ProjectSandboxSettings,
  SandboxInstance,
  SandboxLaunchSpec,
  SandboxTierProvider,
  TierProbeResult,
  WrappedProcessHandle,
} from "./types.js";

export interface HostSandboxSelectorOptions {
  readonly settings?: ProjectSandboxSettings;
  readonly pathClassifier?: (target: string) => Promise<PathClass> | PathClass;
  readonly now?: () => string;
  readonly dockerCommand?: string;
  readonly wslCommand?: string;
  readonly helperPath?: string;
  readonly broker?: TierCBrokerApi;
}

function adaptTierALaunch(spec: SandboxLaunchSpec): TierALaunchSpec {
  const home = os.homedir();
  return {
    attemptId: spec.attemptId,
    taskId: spec.taskId,
    projectId: spec.projectId,
    worktree: spec.worktreePath,
    tempDir: spec.tempPath,
    buildOutputDir: spec.tempPath,
    developerCheckout: spec.projectPath,
    harnessDataRoot: spec.tempPath,
    userProfile: process.env.USERPROFILE ?? home,
    localAppData: process.env.LOCALAPPDATA ?? spec.tempPath,
    appData: process.env.APPDATA ?? spec.tempPath,
    toolchainRoots: [],
    pnpmStore: spec.packageStorePath ?? spec.tempPath,
    otherWorktrees: [],
    mcpPort: 4320,
    proxyPort: 4318,
    mode: spec.mode === "wrapped" ? "wrapped" : "per_command",
    ...(spec.limits?.memoryBytes !== undefined ? { jobMemoryBytes: spec.limits.memoryBytes } : {}),
    ...(spec.limits?.pidsLimit !== undefined ? { activeProcessLimit: spec.limits.pidsLimit } : {}),
  };
}

function adaptTierBLaunch(spec: SandboxLaunchSpec): TierBLaunchSpec {
  const home = os.homedir();
  return {
    attemptId: spec.attemptId,
    taskId: spec.taskId,
    projectId: spec.projectId,
    worktree: spec.worktreePath,
    tempDir: spec.tempPath,
    buildOutputDir: spec.tempPath,
    developerCheckout: spec.projectPath,
    harnessDataRoot: spec.tempPath,
    userProfile: process.env.USERPROFILE ?? home,
    localAppData: process.env.LOCALAPPDATA ?? spec.tempPath,
    appData: process.env.APPDATA ?? spec.tempPath,
    toolchainRoots: [],
    pnpmStore: spec.packageStorePath ?? spec.tempPath,
    otherWorktrees: [],
    mcpPort: 4320,
    proxyPort: 4318,
    mode: spec.mode === "wrapped" ? "wrapped" : "per_command",
    ...(spec.limits?.memoryBytes !== undefined ? { jobMemoryBytes: spec.limits.memoryBytes } : {}),
    ...(spec.limits?.pidsLimit !== undefined ? { activeProcessLimit: spec.limits.pidsLimit } : {}),
  };
}

function wrapTierAProvider(provider: TierAMxcProvider): SandboxTierProvider {
  const instances = new WeakMap<SandboxInstance, TierAInstance>();
  return {
    tier: "A",
    capabilities: provider.capabilities,
    async probe(): Promise<TierProbeResult> {
      const result = await provider.probe();
      const launchable = result.launchable === true;
      const reason = result.reason ?? (launchable ? undefined : result.launchBlocker ?? "mxc_requires_pinned_helper");
      return {
        tier: "A",
        available: result.available === true && launchable,
        ...(reason ? { reason } : {}),
        requiresAdmin: result.capabilities.requiresAdmin,
        capabilities: result.capabilities,
      };
    },
    async acquireWarmInstance(spec: SandboxLaunchSpec): Promise<SandboxInstance> {
      const inner = await provider.acquireWarmInstance(adaptTierALaunch(spec));
      const wrapped: SandboxInstance = {
        id: inner.id,
        tier: "A",
        worktreePath: spec.worktreePath,
        tempPath: spec.tempPath,
      };
      instances.set(wrapped, inner);
      return wrapped;
    },
    async executeCommand(instance: SandboxInstance, command: CommandSpec): Promise<CommandResult> {
      const inner = instances.get(instance);
      if (!inner) throw new Error(`Unknown Tier A sandbox instance: ${instance.id}`);
      const result = await provider.executeCommand(inner, {
        command: command.executable,
        args: command.args,
        ...(command.timeoutMs !== undefined ? { timeoutMs: command.timeoutMs } : {}),
      });
      return {
        exitCode: result.exitCode ?? 1,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    },
    async spawnWrappedProcess(): Promise<WrappedProcessHandle> {
      throw new Error("Tier A wrapped process requires vendor token configuration.");
    },
    async disposeInstance(instance: SandboxInstance): Promise<void> {
      const inner = instances.get(instance);
      if (!inner) return;
      instances.delete(instance);
      await provider.disposeInstance(inner);
    },
  };
}

function wrapTierBProvider(provider: TierBSandboxUsersProvider): SandboxTierProvider {
  const instances = new WeakMap<SandboxInstance, TierBInstance>();
  return {
    tier: "B",
    capabilities: provider.capabilities,
    async probe(): Promise<TierProbeResult> {
      const result = await provider.probe();
      return {
        tier: "B",
        available: result.available,
        ...(result.reason ? { reason: result.reason } : {}),
        requiresAdmin: result.capabilities.requiresAdmin,
        capabilities: result.capabilities,
      };
    },
    async acquireWarmInstance(spec: SandboxLaunchSpec): Promise<SandboxInstance> {
      const inner = await provider.acquireWarmInstance(adaptTierBLaunch(spec));
      const wrapped: SandboxInstance = {
        id: inner.id,
        tier: "B",
        worktreePath: spec.worktreePath,
        tempPath: spec.tempPath,
      };
      instances.set(wrapped, inner);
      return wrapped;
    },
    async executeCommand(instance: SandboxInstance, command: CommandSpec): Promise<CommandResult> {
      const inner = instances.get(instance);
      if (!inner) throw new Error(`Unknown Tier B sandbox instance: ${instance.id}`);
      const result = await provider.executeCommand(inner, {
        command: command.executable,
        args: command.args,
        ...(command.timeoutMs !== undefined ? { timeoutMs: command.timeoutMs } : {}),
      });
      return {
        exitCode: result.exitCode ?? 1,
        stdout: result.stdout,
        stderr: result.stderr,
      };
    },
    async spawnWrappedProcess(): Promise<WrappedProcessHandle> {
      throw new Error("Tier B wrapped process requires vendor token configuration.");
    },
    async disposeInstance(instance: SandboxInstance): Promise<void> {
      const inner = instances.get(instance);
      if (!inner) return;
      instances.delete(instance);
      await provider.disposeInstance(inner);
    },
  };
}

/**
 * Builds a host-probing `SandboxTierSelector` wired with real Tier A (MXC), Tier B (Sandbox Users),
 * Tier D (Docker/WSL2), and honest Tier C (write-ACL broker) providers.
 */
export function createHostSandboxSelector(options: HostSandboxSelectorOptions = {}): SandboxTierSelector {
  const tierA = wrapTierAProvider(
    createTierAMxcProvider({
      jobManager: createTierAJobManager(),
      logger: createTierAAuditLog(),
      governor: createTierAGovernor(),
      ...(options.helperPath ? { helperPath: options.helperPath } : {}),
    }),
  );

  const tierBLogger = new TierBMemoryAuditLog();
  const tierB = wrapTierBProvider(
    createTierBSandboxUsersProvider({
      provisioner: new TierBAdminProvisioner({
        runner: new RefusingScriptRunner(),
        protector: new MemorySecretProtector(),
        developerSid: "S-1-5-21-0-0-0-1000",
        proxyPort: 4318,
        mcpPort: 4320,
        logger: tierBLogger,
      }),
      inspector: readWindowsTierBInspector(),
      volumeOf: (target) => ({ fileSystem: "ntfs", devDrive: false, unc: target.startsWith("\\\\") }),
      acl: new EmptySlotAclManager({
        accountSid: DEFAULT_OFFLINE_SID,
        acl: new RecordingAclPort(),
        userProfile: os.homedir(),
      }),
      jobManager: new TierBMemoryJobManager(),
      logger: tierBLogger,
      governor: new TierBMemoryGovernor(),
      logon: new RefusingLogonExecutor(),
    }),
  );

  const tierD = new TierDContainerProvider({
    ...(options.dockerCommand ? { dockerCommand: options.dockerCommand } : {}),
    ...(options.wslCommand ? { wslCommand: options.wslCommand } : {}),
  });

  const tierC = new TierCRestrictedTokenProvider({
    broker: options.broker ?? sharedTierCBroker(),
  });

  return new SandboxTierSelector({
    providers: { tierA, tierB, tierD, tierC },
    ...(options.settings ? { settings: options.settings } : {}),
    ...(options.pathClassifier ? { pathClassifier: options.pathClassifier } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
}
