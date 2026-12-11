// covers: AREA-EXEC — WindowsResourceTelemetryCollector
// covers: AREA-EXEC — HardwareSnapshotSchema
// covers: AREA-EXEC — UiLatencyHeartbeatMonitor
// covers: AREA-EXEC — prebuilt win32 helper lookup
import { afterEach, describe, expect, it } from "vitest";
import { ManualScheduler } from "../../src/telemetry/cadence.js";
import { WindowsResourceTelemetryCollector } from "../../src/telemetry/collector.js";
import { ManualLowMemorySource, MemoryNotificationWatcher } from "../../src/telemetry/memory-notification.js";
import { MemoryTelemetryDbRepo } from "../../src/telemetry/ports.js";
import { PollSubprocessGuard } from "../../src/telemetry/poll-guard.js";
import { neutralUi } from "../../src/telemetry/snapshot.js";
import { SYNTHETIC_SCENARIOS, SyntheticTelemetryProvider, syntheticScenario } from "../../src/telemetry/synthetic-provider.js";
import { UiLatencyHeartbeatMonitor } from "../../src/telemetry/ui-latency.js";
import { ACTIVE_POLL_MS, BYTES_PER_GB, HardwareSnapshotError, IDLE_POLL_MS, MAX_COLLECTOR_CPU_RATIO, MAX_COLLECTOR_RAM_BYTES, MAX_SAMPLE_MS, UI_HEARTBEAT_HZ, UI_LATENCY_PRESSURE_MS } from "../../src/telemetry/types.js";
import { Win32NativeTelemetryProvider, type Win32SampleSource } from "../../src/telemetry/win32-provider.js";
import { findPrebuiltWin32Helper, isWin32HelperExecutable, type HelperSample } from "../../src/telemetry/win32-helper-client.js";
import { HardwareSnapshotSchema } from "../../src/telemetry/schema.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("collector", () => {
describe("WindowsResourceTelemetryCollector", () => {
  it("polls at 1s while a build is active, 5s while idle, and 0 Hz while suspended", () => {
    const scheduler = new ManualScheduler();
    const collector = new WindowsResourceTelemetryCollector({
      provider: SyntheticTelemetryProvider.scenario("low-memory"),
      scheduler,
    });
    collector.start();
    expect(scheduler.pendingDelay()).toBe(IDLE_POLL_MS);
    collector.setBuildActive(true);
    expect(scheduler.pendingDelay()).toBe(ACTIVE_POLL_MS);
    collector.suspend();
    expect(scheduler.pendingDelay()).toBeNull();
    expect(collector.cadence()).toBe("suspended");
    collector.resume(true);
    expect(scheduler.pendingDelay()).toBe(ACTIVE_POLL_MS);
    collector.stop();
  });

  it("keeps the ring buffer and telemetry flush under 15 MB", async () => {
    const telemetry = new MemoryTelemetryDbRepo();
    const collector = new WindowsResourceTelemetryCollector({
      provider: SyntheticTelemetryProvider.scenario("split-drive"),
      telemetry,
    });
    for (let index = 0; index < 5000; index += 1) await collector.sampleOnce();
    expect(collector.ringLength()).toBeLessThanOrEqual(256);
    expect(telemetry.rows.length).toBeLessThanOrEqual(2000);
    expect(collector.retainedBytes()).toBeLessThan(MAX_COLLECTOR_RAM_BYTES);
    expect(collector.latest()?.disk.tightestDrive).toBe("C:");
    await collector.close();
  });

  it("stays under the 5 ms and 0.5% CPU sample budget on the synthetic path", async () => {
    const collector = new WindowsResourceTelemetryCollector({
      provider: SyntheticTelemetryProvider.scenario("commit-exhaustion"),
    });
    collector.setBuildActive(true);
    const durations: number[] = [];
    for (let index = 0; index < 30; index += 1) {
      const snapshot = await collector.sampleOnce();
      durations.push(snapshot.sampleDurationMs);
    }
    const mean = durations.reduce((sum, value) => sum + value, 0) / durations.length;
    expect(mean).toBeLessThan(MAX_SAMPLE_MS);
    expect(mean / ACTIVE_POLL_MS).toBeLessThan(MAX_COLLECTOR_CPU_RATIO);
    await collector.close();
  });

  it("signals low memory from the kernel watcher without waiting for the next poll", async () => {
    const source = new ManualLowMemorySource();
    const lowMemory = new MemoryNotificationWatcher(source);
    lowMemory.start();
    let signaled = false;
    lowMemory.onLowMemory(() => {
      signaled = true;
    });
    source.emit(true);
    expect(signaled).toBe(true);
    const collector = new WindowsResourceTelemetryCollector({
      provider: SyntheticTelemetryProvider.scenario("commit-exhaustion"),
      lowMemory,
    });
    const snapshot = await collector.sampleOnce();
    expect(snapshot.memory.lowMemoryNotification).toBe(true);
    expect(snapshot.memory.commitExhausted).toBe(true);
    await collector.close();
  });

  it("overlays foreground UI lag and ignores a minimized window", async () => {
    const ui = new UiLatencyHeartbeatMonitor(1);
    const collector = new WindowsResourceTelemetryCollector({
      provider: SyntheticTelemetryProvider.scenario("low-memory"),
      ui,
    });
    ui.ingest({ atMs: 1, uiLatencyMs: 1000, documentHidden: true, interacting: true });
    const hidden = await collector.sampleOnce();
    expect(hidden.ui.pressure).toBe(false);
    expect(hidden.ui.suppressedHidden).toBe(true);
    ui.ingest({ atMs: 2, uiLatencyMs: 70, documentHidden: false, interacting: true });
    const visible = await collector.sampleOnce();
    expect(visible.ui.pressure).toBe(true);
    expect(visible.ui.uiLatencyMs).toBe(70);
    await collector.close();
  });

  it("uses supervisor job accounting when the native job open is denied", async () => {
    const collector = new WindowsResourceTelemetryCollector({
      provider: SyntheticTelemetryProvider.scenario("low-memory"),
      jobs: {
        listActiveJobs: () => [{ id: "job-1", name: "Local\\EFHarness-job-1", role: "verifier" }],
        queryJobAccounting: () => ({
          peakJobMemoryUsedBytes: 4096,
          currentWorkingSetBytes: 2048,
          totalUserTimeMs: 12,
          totalKernelTimeMs: 4,
          activeProcessCount: 2,
        }),
      },
    });
    const snapshot = await collector.sampleOnce();
    expect(snapshot.jobs[0]).toMatchObject({
      jobId: "job-1",
      role: "verifier",
      peakJobMemoryUsedBytes: 4096,
      currentWorkingSetBytes: 2048,
      totalUserTimeMs: 12,
      totalKernelTimeMs: 4,
      activeProcessCount: 2,
      metricUnavailable: false,
    });
    await collector.close();
  });
});

describe("Win32 metric isolation", () => {
  it("keeps memory and disk flowing when Defender and a job return ACCESS_DENIED", async () => {
    const provider = new Win32NativeTelemetryProvider(new DeniedDefenderSource());
    const snapshot = await provider.sample({
      sampledAtMs: 1,
      cadence: "active",
      workspacePath: "D:\\work\\repo",
      appDataPath: "C:\\Users\\dev\\AppData\\Local",
      jobs: [{ id: "job-1", name: "denied", role: "worker" }],
      ui: neutralUi(),
    });
    expect(snapshot.memory.metricUnavailable).toBe(false);
    expect(snapshot.memory.totalPhysicalBytes).toBe(16 * 1024 * 1024 * 1024);
    expect(snapshot.disk.volumes[1]?.metricUnavailable).toBe(false);
    expect(snapshot.defender.metricUnavailable).toBe(true);
    expect(snapshot.defender.settingsMutated).toBe(false);
    expect(snapshot.jobs[0]?.metricUnavailable).toBe(true);
    expect(snapshot.jobs[0]?.role).toBe("worker");
    expect(snapshot.gpu.gpuAvailable).toBe(false);
    expect(snapshot.gpu.sharedVramBudgetBytes).toBe(0);
    expect(snapshot.unavailableMetrics).toContain("defender");
    expect(snapshot.unavailableMetrics).toContain("jobs");
    await provider.close();
  });

  it("isolates a malformed memory section from disk and GPU", async () => {
    const provider = new Win32NativeTelemetryProvider(new MalformedMemorySource());
    const snapshot = await provider.sample({
      sampledAtMs: 2,
      cadence: "idle",
      workspacePath: "C:\\repo",
      appDataPath: "C:\\Users\\dev\\AppData\\Local",
      jobs: [],
      ui: neutralUi(),
    });
    expect(snapshot.memory.metricUnavailable).toBe(true);
    expect(snapshot.disk.volumes[0]?.freeBytes).toBe(80);
    expect(snapshot.gpu.gpuAvailable).toBe(false);
    expect(snapshot.gpu.sharedVramBudgetBytes).toBe(32);
    expect(snapshot.unavailableMetrics).toContain("memory");
    await provider.close();
  });
});

describe("poll subprocess guard", () => {
  it("rejects powershell, cmd, and wmic, and any spawn during a sample", () => {
    const guard = new PollSubprocessGuard();
    expect(() => guard.assertCanStart("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")).toThrow(
      /powershell.exe/,
    );
    expect(() => guard.assertCanStart("C:\\Windows\\System32\\cmd.exe")).toThrow(/cmd.exe/);
    expect(() => guard.assertCanStart("C:\\Windows\\System32\\wbem\\wmic.exe")).toThrow(/wmic.exe/);
    guard.enterSample();
    expect(() => guard.assertCanStart("C:\\helper.exe")).toThrow(/subprocess/);
    expect(guard.sampleProcessStarts).toBe(1);
    guard.exitSample();
  });
});

class DeniedDefenderSource implements Win32SampleSource {
  async sample(): Promise<HelperSample> {
    return baseSample({
      defender: {
        ok: false,
        cpuPercent: 45,
        accessDenied: true,
        found: true,
        error: "ACCESS_DENIED",
      },
      jobs: [
        {
          id: "job-1",
          name: "denied",
          role: "worker",
          ok: false,
          peakJobMemoryUsed: 0,
          currentWorkingSet: 0,
          totalUserTimeMs: 0,
          totalKernelTimeMs: 0,
          activeProcesses: 0,
          win32: 5,
          error: "ACCESS_DENIED",
        },
      ],
    });
  }

  async close(): Promise<void> {
    return undefined;
  }
}

class MalformedMemorySource implements Win32SampleSource {
  async sample(): Promise<HelperSample> {
    const sample = baseSample();
    return {
      ...sample,
      memory: { ...sample.memory, ok: true, totalPhys: -1 },
      gpu: { ...sample.gpu, sharedVramBudgetBytes: 32 },
    };
  }

  async close(): Promise<void> {
    return undefined;
  }
}

function baseSample(overrides: Partial<HelperSample> = {}): HelperSample {
  const gib = 1024 * 1024 * 1024;
  return {
    memory: {
      ok: true,
      totalPhys: 16 * gib,
      availPhys: 8 * gib,
      totalPage: 20 * gib,
      availPage: 10 * gib,
      load: 50,
      error: null,
    },
    lowMemory: false,
    lowMemoryOk: true,
    disk: {
      workspace: { ok: true, path: "D:\\work\\repo", free: 80, total: 100, error: null },
      appData: { ok: true, path: "C:\\Users\\dev\\AppData\\Local", free: 40, total: 100, error: null },
      queueLength: 0.2,
      ioBusyPercent: 3,
      queueOk: true,
    },
    gpu: {
      ok: true,
      available: false,
      adapterName: null,
      budgetBytes: null,
      currentUsageBytes: null,
      availableForReservationBytes: null,
      sharedVramBudgetBytes: overrides.gpu?.sharedVramBudgetBytes ?? 0,
      error: null,
    },
    defender: {
      ok: true,
      cpuPercent: 1,
      accessDenied: false,
      found: true,
      error: null,
    },
    jobs: [],
    ...overrides,
  };
}
});

describe("synthetic-telemetry", () => {
describe("HardwareSnapshotSchema", () => {
  it("accepts every synthetic scenario", () => {
    for (const name of SYNTHETIC_SCENARIOS) {
      const parsed = HardwareSnapshotSchema.parse(syntheticScenario(name, 10));
      expect(parsed.schemaId).toBe("ef.governor.hardware_snapshot.v1");
      expect(parsed.provider).toBe("synthetic");
    }
  });

  it("rejects a hidden window that claims UI pressure", () => {
    const frame = syntheticScenario("low-memory");
    const invalid = {
      ...frame,
      ui: { ...neutralUi(), windowVisible: false, pressure: true, uiLatencyMs: 80, suppressedHidden: true },
    };
    expect(HardwareSnapshotSchema.safeParse(invalid).success).toBe(false);
  });

  it("rejects Defender settings mutation", () => {
    const frame = syntheticScenario("defender-contention");
    const invalid = { ...frame, defender: { ...frame.defender, settingsMutated: true } };
    const parsed = HardwareSnapshotSchema.safeParse(invalid);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error).toBeInstanceOf(HardwareSnapshotError);
  });
});

describe("SyntheticTelemetryProvider", () => {
  it("replays low memory, commit exhaustion, split drives, and Defender contention", async () => {
    const provider = SyntheticTelemetryProvider.playlist([...SYNTHETIC_SCENARIOS]);
    const request = {
      sampledAtMs: 5,
      cadence: "active" as const,
      workspacePath: "D:\\work\\repo",
      appDataPath: "C:\\Users\\dev\\AppData\\Local",
      jobs: [],
      ui: neutralUi(),
    };
    const low = await provider.sample(request);
    expect(low.memory.lowMemoryNotification).toBe(true);
    expect(low.memory.physicalFreeRatio).toBeLessThan(0.1);
    const commit = await provider.sample({ ...request, sampledAtMs: 6 });
    expect(commit.memory.physicalFreeRatio).toBeCloseTo(0.3, 5);
    expect(commit.memory.availablePageFileBytes).toBeLessThan(BYTES_PER_GB);
    expect(commit.memory.commitExhausted).toBe(true);
    expect(commit.memory.lowMemoryNotification).toBe(false);
    const split = await provider.sample({ ...request, sampledAtMs: 7 });
    expect(split.disk.volumes.map((volume) => volume.drive)).toEqual(["D:", "C:"]);
    expect(split.disk.tightestDrive).toBe("C:");
    expect(split.disk.tightestRole).toBe("appdata");
    expect(split.disk.belowPause5Gb).toBe(true);
    expect(split.disk.belowEmergency2Gb).toBe(false);
    expect(split.disk.volumes[0]?.freeBytes).toBe(500 * BYTES_PER_GB);
    const defender = await provider.sample({ ...request, sampledAtMs: 8 });
    expect(defender.defender.processName).toBe("MsMpEng.exe");
    expect(defender.defender.cpuPercent).toBe(45);
    expect(defender.defender.avContentionActive).toBe(true);
    expect(defender.defender.settingsMutated).toBe(false);
    expect(defender.defender.exclusionTip).toContain("never changes its settings");
    await provider.close();
  });
});
});

describe("ui-latency", () => {
describe("UiLatencyHeartbeatMonitor", () => {
  it("reports sustained foreground lag above 50 ms while the user is interacting", () => {
    const monitor = new UiLatencyHeartbeatMonitor();
    monitor.ingest({ atMs: 0, uiLatencyMs: 80, documentHidden: false, interacting: true });
    expect(monitor.assessment().pressure).toBe(false);
    monitor.ingest({ atMs: 1000, uiLatencyMs: 90, documentHidden: false, interacting: true });
    const visible = monitor.assessment();
    expect(visible.pressure).toBe(true);
    expect(visible.uiLatencyMs).toBe(90);
    expect(visible.windowVisible).toBe(true);
    expect(visible.heartbeatHz).toBe(UI_HEARTBEAT_HZ);
    expect(visible.uiLatencyMs).toBeGreaterThan(UI_LATENCY_PRESSURE_MS);
  });

  it("suppresses throttled background rAF intervals while the window is hidden", () => {
    const monitor = new UiLatencyHeartbeatMonitor(1);
    monitor.ingest({ atMs: 0, uiLatencyMs: 1000, documentHidden: true, interacting: true });
    monitor.ingest({ atMs: 1000, uiLatencyMs: 1000, documentHidden: true, interacting: false });
    const hidden = monitor.assessment();
    expect(hidden.pressure).toBe(false);
    expect(hidden.suppressedHidden).toBe(true);
    expect(hidden.windowVisible).toBe(false);
    expect(hidden.uiLatencyMs).toBeNull();
    expect(hidden.consecutiveLagSamples).toBe(0);
  });

  it("does not treat idle foreground frames as interaction lag", () => {
    const monitor = new UiLatencyHeartbeatMonitor(1);
    monitor.ingest({ atMs: 0, uiLatencyMs: 80, documentHidden: false, interacting: false });
    expect(monitor.assessment().pressure).toBe(false);
  });
});
});

describe("win32-helper-prebuilt", () => {
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("prebuilt win32 helper lookup", () => {
  it("uses an MZ helper and ignores a non-executable file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-win32-helper-"));
    dirs.push(dir);
    const decoy = path.join(dir, "win32-helper.exe");
    fs.writeFileSync(decoy, "not a pe");
    expect(isWin32HelperExecutable(decoy)).toBe(false);
    expect(findPrebuiltWin32Helper([dir])).toBeNull();
    fs.writeFileSync(decoy, Buffer.from([0x4d, 0x5a, 0x00, 0x00]));
    expect(findPrebuiltWin32Helper([dir])).toBe(decoy);
  });
});
});

