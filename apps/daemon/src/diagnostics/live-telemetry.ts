import os from "node:os";
import {
  PressureHysteresisStateMachine,
  openWindowsResourceTelemetryCollector,
  type WindowsResourceTelemetryCollector,
} from "@ef-harness/governor";
import { emptyPools } from "./telemetry-parse.js";
import type { HardwareSample, PressureLevel, PressurePoint } from "./types.js";

type CollectedSnapshot = NonNullable<ReturnType<WindowsResourceTelemetryCollector["latest"]>>;
type AdmissionSnapshot = Exclude<Parameters<PressureHysteresisStateMachine["sample"]>[1], undefined>;

export interface ResourceTelemetryFeed {
  readonly error: string | null;
  readSamples(sinceMs: number): readonly HardwareSample[];
  currentPressure(): PressurePoint | null;
  close(): Promise<void>;
}

/**
 * One collector and one pressure machine for the daemon process.
 * A missing Win32 helper is reported; samples are not invented.
 */
export async function openResourceTelemetry(): Promise<ResourceTelemetryFeed> {
  try {
    const collector = await openWindowsResourceTelemetryCollector();
    collector.start();
    await collector.sampleOnce();
    return new LiveResourceTelemetry(collector, null);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return new LiveResourceTelemetry(null, message);
  }
}

class LiveResourceTelemetry implements ResourceTelemetryFeed {
  private readonly pressure: PressureHysteresisStateMachine | null;

  constructor(
    private readonly collector: WindowsResourceTelemetryCollector | null,
    readonly error: string | null,
  ) {
    const latest = collector?.latest() ?? null;
    this.pressure = latest === null ? null : new PressureHysteresisStateMachine({ current: () => toAdmission(latest) });
    if (latest !== null && this.pressure !== null) this.pressure.sample(latest.sampledAtMs, toAdmission(latest));
  }

  readSamples(sinceMs: number): readonly HardwareSample[] {
    if (this.collector === null) return [];
    return this.collector.samplesSince(sinceMs).map((snapshot) => toDiagnosticSample(snapshot, this.currentPressure()?.level ?? "Green"));
  }

  currentPressure(): PressurePoint | null {
    const latest = this.collector?.latest() ?? null;
    if (latest === null || this.pressure === null) return null;
    const level = this.pressure.sample(latest.sampledAtMs, toAdmission(latest));
    return { at: latest.sampledAtMs, level: diagnosticLevel(level), reason: "resource sample" };
  }

  async close(): Promise<void> {
    this.pressure?.stop();
    await this.collector?.close();
  }
}

function diagnosticLevel(level: "GREEN" | "YELLOW" | "ORANGE" | "RED"): PressureLevel {
  if (level === "YELLOW") return "Yellow";
  if (level === "ORANGE") return "Orange";
  if (level === "RED") return "Red";
  return "Green";
}

function toDiagnosticSample(snapshot: CollectedSnapshot, pressure: PressureLevel): HardwareSample {
  const project = snapshot.disk.volumes[0];
  const appData = snapshot.disk.volumes[1];
  return {
    at: snapshot.sampledAtMs,
    ramUsedBytes: Math.max(0, snapshot.memory.totalPhysicalBytes - snapshot.memory.availablePhysicalBytes),
    ramTotalBytes: snapshot.memory.totalPhysicalBytes,
    commitUsedBytes: Math.max(0, snapshot.memory.totalPageFileBytes - snapshot.memory.availablePageFileBytes),
    commitLimitBytes: snapshot.memory.totalPageFileBytes,
    diskFreeProjectBytes: project?.freeBytes ?? 0,
    diskFreeAppDataBytes: appData?.freeBytes ?? 0,
    avCpuPercent: snapshot.defender.cpuPercent,
    uiInputToPaintP95Ms: snapshot.ui.uiLatencyMs ?? 0,
    pressure,
    pools: emptyPools(),
  };
}

function toAdmission(snapshot: CollectedSnapshot): AdmissionSnapshot {
  const mb = (bytes: number) => Math.round(bytes / (1024 * 1024));
  const project = snapshot.disk.volumes[0];
  const appData = snapshot.disk.volumes[1];
  return {
    sampledAtMs: snapshot.sampledAtMs,
    totalPhysMb: mb(snapshot.memory.totalPhysicalBytes),
    availPhysMb: mb(snapshot.memory.availablePhysicalBytes),
    totalCommitMb: mb(snapshot.memory.totalPageFileBytes),
    availCommitMb: mb(snapshot.memory.availablePageFileBytes),
    lowMemoryNotification: snapshot.memory.lowMemoryNotification,
    cpuCoreCount: os.availableParallelism(),
    cpuLoadRatio: 0,
    defenderCpuRatio: snapshot.defender.cpuPercent / 100,
    avContentionActive: snapshot.defender.avContentionActive,
    uiLatencyMs: snapshot.ui.uiLatencyMs ?? 0,
    uiSampleValid: snapshot.ui.uiLatencyMs !== null,
    gpuAvailable: snapshot.gpu.gpuAvailable,
    gpuClass: "none",
    vramBudgetMb: mb(snapshot.gpu.budgetBytes ?? 0),
    vramUsedMb: mb(snapshot.gpu.currentUsageBytes ?? 0),
    projectDisk: {
      letter: project?.drive ?? "",
      freeBytes: project?.freeBytes ?? 0,
      totalBytes: project?.totalBytes ?? 0,
    },
    appDataDisk: {
      letter: appData?.drive ?? "",
      freeBytes: appData?.freeBytes ?? 0,
      totalBytes: appData?.totalBytes ?? 0,
    },
    diskQueueDepth: snapshot.disk.queueLength ?? 0,
    ioLatencyMs: 0,
    storageClass: "ssd",
    devDrive: false,
  };
}
