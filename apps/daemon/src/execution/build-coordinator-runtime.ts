/** BuildCoordinator: OpenCode runtime wiring (probe, provider relay, live sessions, adapter disposal). */

import { antigravityChosenForWorkers } from "./antigravity-build.js";
import { opencode } from "@ef-harness/runtime-adapters";
import { type RuntimeSnapshotSection } from "@ef-harness/shared-contracts";
import { readNewestEnabledProviderKey } from "../connections/usage-and-keys.js";
import { readRoleModels } from "../models/role-model-settings.js";
import { subscriptionWorkerModel } from "./build-crew.js";
import { PROVIDER_DEFAULTS } from "../models/model-catalog.js";
import { customUpstream } from "./coding-connection.js";
import { providerRoute, startProviderRelay, type ProviderRelay } from "../models/provider-relay.js";
import { probeAllForeignRuntimes, type RuntimeSelectionMode } from "./foreign-runtime-registry.js";
import {
  createWindowsCompatibleAcpSpawner,
  createWindowsCompatibleCommandRunner,
} from "./opencode-windows.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator, RuntimeProbeRecord } from "./build-coordinator.js";
import {
  defaultOpenCodeBinaryPath,
  FALLBACK_PROBE_BASE_URL,
  META_RUNTIME_PROBE,
  sqlRun,
  toProviderId,
} from "./build-coordinator-support.js";

/**
 * Probes OpenCode CLI & ACP support (wrapping Windows `.cmd` cleanly). If OpenCode
 * is missing or non-compliant, switches to `@ef-harness/worker-loop` fallback with
 * an explicit user-visible `fallbackNotice`.
 */
export async function probeRuntime(
  self: BuildCoordinator,
  overrideBinaryPath?: string,
  explicitRuntime?: ActiveProjectRuntime | null,
  options?: {
    readonly preferredRuntime?: RuntimeSelectionMode;
    readonly geminiOptIn?: boolean;
    /**
     * The startup probe passes a runner whose fixed OpenCode commands were run off the event loop. Other callers leave
     * it out and get the synchronous runner, as before.
     */
    readonly prefetchOpenCode?: (binaryPath: string) => Promise<opencode.CommandRunner>;
  },
): Promise<RuntimeProbeRecord> {
  const runtime = explicitRuntime ?? self.opts.projectRuntime.activeProject();
  const binaryPath = defaultOpenCodeBinaryPath(overrideBinaryPath ?? self.opts.openCodeBinaryPath);
  const keyInfo = runtime ? await self.readVaultKeyInMemory(runtime) : null;

  const probeConnection: opencode.ProviderConnection = runtime
    ? await self.providerConnection(runtime, keyInfo)
    : {
        connectionId: "conn-none",
        provider: "openai",
        model: PROVIDER_DEFAULTS.openai.strong,
        baseUrl: FALLBACK_PROBE_BASE_URL,
        paid: false,
      };

  const commandRunner = options?.prefetchOpenCode
    ? await options.prefetchOpenCode(binaryPath)
    : createWindowsCompatibleCommandRunner();
  const adapter = new opencode.OpenCodeRuntimeAdapter({
    binaryPath,
    commandRunner,
    spawnAcp: createWindowsCompatibleAcpSpawner(),
    jobs: self.jobs,
    connection: probeConnection,
  });

  const probe = await adapter.probe();
  const auth = await adapter.authStatus();
  const foreignRuntimes = await probeAllForeignRuntimes({
    broker: self.opts.getBroker(),
    openCodeBinaryPath: binaryPath,
    openCodeConnection: probeConnection,
    openCodeJobs: self.jobs,
    openCodeCommandRunner: commandRunner,
    ...(options?.geminiOptIn !== undefined ? { geminiOptIn: options.geminiOptIn } : {}),
    antigravityOptIn: antigravityChosenForWorkers(self),
  });

  const openCodeReady =
    probe.installed && probe.supportsAcp && probe.trust === "conformance_verified";
  // Choosing Antigravity for Workers is what selects it: it only codes whole tasks, through this path.
  const preferred = antigravityChosenForWorkers(self) ? "antigravity" : options?.preferredRuntime;
  let activeRuntime: RuntimeSelectionMode = openCodeReady ? "opencode" : "worker-loop";
  if (preferred === "worker-loop") {
    activeRuntime = "worker-loop";
  } else if (preferred !== undefined) {
    const entry = foreignRuntimes[preferred];
    activeRuntime =
      entry.enabled && entry.optedIn && entry.installed && entry.compliant
        ? preferred
        : "worker-loop";
  }

  const fallbackActive = activeRuntime === "worker-loop";
  const fallbackNotice = fallbackActive
    ? probe.status === "version_too_old"
      ? `Your coding tool is version ${probe.version ?? "unknown"}, older than EF needs, so this build uses EF's own simpler worker. Update the tool to use it.`
      : `No usable coding tool was found at "${binaryPath}" (${probe.message}), so this build uses EF's own simpler worker.`
    : null;

  const record: RuntimeProbeRecord = {
    binaryPath,
    activeRuntime,
    fallbackActive,
    fallbackNotice,
    foreignRuntimes,
    probe: {
      installed: probe.installed,
      version: probe.version,
      supportsAcp: probe.supportsAcp,
      trust: probe.trust,
      status: probe.status,
      compliant: probe.compliant,
      gateReason: probe.gateReason,
      message: probe.message,
    },
    auth: {
      signedIn: auth.signedIn,
      provider: auth.provider,
      source: auth.source,
    },
    lastProbedAt: self.now(),
  };

  self.lastProbe = record;
  if (runtime && runtime.stateDb.mode === "readwrite") {
    runtime.stateDb.setMeta(META_RUNTIME_PROBE, JSON.stringify(record));
  }
  self.emit([
    {
      type: "runtime.probed",
      payload: {
        activeRuntime: record.activeRuntime,
        fallbackActive: record.fallbackActive,
        fallbackNotice: record.fallbackNotice,
        binaryPath: record.binaryPath,
        probe: record.probe,
      },
    },
  ]);
  return record;
}

export function runtimeSnapshotSection(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime | null,
): RuntimeSnapshotSection {
  let record = self.lastProbe;
  if (!record && runtime) {
    const persisted = runtime.stateDb.getMeta(META_RUNTIME_PROBE);
    if (persisted) {
      try {
        record = JSON.parse(persisted) as RuntimeProbeRecord;
      } catch {
        record = null;
      }
    }
  }
  return {
    activeRuntime: record ? record.activeRuntime : "none",
    fallbackActive: record?.fallbackActive ?? false,
    fallbackNotice: record?.fallbackNotice ?? null,
    binaryPath: record?.binaryPath ?? null,
    probe: record?.probe ?? null,
    auth: record?.auth ?? null,
    activeSessions: [...self.activeSessions.values()].map((s) => ({
      sessionId: s.sessionId,
      taskId: s.taskId,
      attemptId: s.attemptId,
      mode: s.mode,
      status: s.status,
      pid: s.pid,
    })),
    paused: self.paused,
    stopped: self.stopped,
    lastProbedAt: record?.lastProbedAt ?? null,
  };
}

export async function readVaultKeyInMemory(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
): Promise<{ readonly provider: string; readonly apiKey: string } | null> {
  const broker = self.opts.getBroker();
  if (!broker) return null;
  // A probe only asks whether a key is usable; an unreadable key is reported as "no key" here, as it was before.
  try {
    return await readNewestEnabledProviderKey({
      broker,
      project: runtime.stateDb,
      profileDir: self.opts.profileDir,
    });
  } catch {
    return null;
  }
}

export const HOST_CONNECTION_ID = "conn-host";
const HOST_RELAY_KEY = "app-subscription";

/** The Workers model picked on the EF settings page, if any. */
export function workerRoleModel(self: BuildCoordinator): string | undefined {
  const broker = self.opts.getBroker();
  return broker ? readRoleModels(broker).worker : undefined;
}

/**
 * Provider connection handed to the OpenCode child: a loopback relay URL (never the real origin),
 * the model that matches the saved provider, and the vault key for the child env only.
 */
export async function providerConnection(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  keyInfo: { readonly provider: string; readonly apiKey: string } | null,
  upstream?: string,
): Promise<opencode.ProviderConnection> {
  if (!keyInfo) {
    const hostModel =
      self.opts.hostBridge && (self.opts.hostBridge.hasHost?.("models") ?? true)
        ? subscriptionWorkerModel(self.crew, workerRoleModel(self))
        : null;
    if (hostModel !== null) {
      // The relay sends every call for this model to the app, so no provider and no real key are involved.
      const hostRelay = await self.ensureProviderRelay("openai", HOST_RELAY_KEY);
      return {
        connectionId: HOST_CONNECTION_ID,
        provider: toProviderId("openai"),
        model: hostModel,
        baseUrl: hostRelay.baseUrl,
        apiKey: HOST_RELAY_KEY,
        paid: false,
      };
    }
    return {
      connectionId: "conn-local",
      provider: "openai",
      model: PROVIDER_DEFAULTS.openai.strong,
      baseUrl: FALLBACK_PROBE_BASE_URL,
      paid: false,
    };
  }
  void runtime;
  const route = providerRoute(keyInfo.provider);
  const address = upstream ?? customUpstream(self, keyInfo.provider).upstream;
  const relay = await self.ensureProviderRelay(keyInfo.provider, keyInfo.apiKey, address);
  return {
    connectionId: `conn-${keyInfo.provider}`,
    provider: toProviderId(keyInfo.provider),
    model: route.model,
    baseUrl: relay.baseUrl,
    apiKey: keyInfo.apiKey,
    paid: true,
  };
}

/**
 * Surfaces a degraded containment state once per run. The real Win32 job object is the normal
 * path; when it cannot be installed (ERROR_NOT_SUPPORTED inside a foreign job) Stop/Pause still
 * works, but only through the `taskkill /T /F` backstop, and the UI must say so.
 */
export function notifyJobDegradation(self: BuildCoordinator): void {
  if (self.degradedNotified) return;
  const reason = self.jobs.degradedReason?.() ?? null;
  if (reason === null) return;
  self.degradedNotified = true;
  self.emit([
    {
      type: "build.runtime_degraded",
      payload: { capability: "job_object", reason, backstop: "taskkill /T /F" },
    },
  ]);
}

export async function ensureProviderRelay(
  self: BuildCoordinator,
  provider: string,
  apiKey: string,
  upstream?: string,
): Promise<ProviderRelay> {
  // Without its own address a custom key would go to the default one, which belongs to another company.
  if (provider === "custom" && !upstream && !self.opts.relayUpstreamBaseUrl) {
    throw new Error("Your custom AI connection has no address. Open Connections, add its base URL, then try again.");
  }
  // The address and the key are part of what a relay is: another one of either needs another relay.
  const identity = JSON.stringify([provider, upstream ?? "", apiKey]);
  if (self.relayState !== null && self.relayState.identity === identity)
    return self.relayState.relay;
  if (self.relayState !== null) {
    await self.relayState.relay.close();
    self.relayState = null;
  }
  const route = providerRoute(provider);
  const relay = await startProviderRelay({
    provider,
    apiKey,
    upstreamBaseUrl: self.opts.relayUpstreamBaseUrl ?? upstream ?? route.upstreamBaseUrl,
    basePath: route.basePath,
    ...(self.opts.hostBridge ? { hostBridge: self.opts.hostBridge } : {}),
    attemptTokens: () => [...self.attemptTokens.values()],
    attemptPolicy: (token) => self.attemptPolicies.get(token) ?? null,
    onUpstream: (info) => {
      const forwardedModel = info.model ?? route.model;
      // Proves the model id was accepted upstream without ever logging the key.
      self.emit([
        {
          type: "build.relay_call",
          payload: {
            provider,
            model: forwardedModel,
            path: info.path,
            status: info.status,
            elapsedMs: info.elapsedMs,
          },
        },
      ]);
      if ([401, 402, 403, 429].includes(info.status)) self.upstreamFailure = info.status;
      void self.getAllowancePacing().observeProviderResponse({
        connectionId: `conn-${provider}`,
        provider,
        modelId: forwardedModel,
        status: info.status,
        ...(info.headers !== undefined ? { headers: info.headers } : {}),
      });
    },
  });
  self.relayState = { identity, relay };
  self.emit([{ type: "build.runtime_relay", payload: { provider, upstream: relay.upstream } }]);
  return relay;
}

export async function terminateLiveSessions(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime | null,
  attemptState: "parked" | "fenced",
  reason: string,
): Promise<void> {
  const entries = [...self.activeSessions.entries()];
  for (const [attemptId, session] of entries) {
    if (session.adapter) {
      try {
        await session.adapter.interrupt(session.sessionId);
      } catch {
        // Interrupt best-effort before terminate.
      }
      try {
        await session.adapter.terminate(session.sessionId);
      } catch {
        // Terminate best-effort.
      }
    }
    if (runtime) {
      try {
        sqlRun(
          runtime.stateDb,
          "UPDATE attempts SET state = ?, ended_at = ?, outcome = ? WHERE id = ? AND state = 'running'",
          [attemptState, self.now(), reason, attemptId],
        );
      } catch {
        // Database might already be closed during shutdown.
      }
    }
    self.activeSessions.delete(attemptId);
  }
  await self.disposeAdapters();
}

/** Closes every sandbox engine opened for check execution (telemetry handles included). */
export function disposeCheckSandboxes(self: BuildCoordinator): void {
  while (self.checkSandboxes.length > 0) {
    const engine = self.checkSandboxes.pop();
    try {
      engine?.close();
    } catch {
      // Telemetry may already be closed during shutdown; closing is best effort.
    }
  }
}

export async function disposeAdapters(self: BuildCoordinator): Promise<void> {
  for (const adapter of self.activeAdapters) {
    try {
      await adapter.dispose();
    } catch {
      // Dispose best-effort.
    }
  }
  self.activeAdapters.clear();
  if (self.relayState !== null) {
    try {
      await self.relayState.relay.close();
    } catch {
      // The relay is a loopback listener; a failed close must not block shutdown.
    }
    self.relayState = null;
  }
}
