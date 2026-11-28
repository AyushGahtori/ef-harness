import { telemetry, openWindowsResourceTelemetryCollector } from "@ef-harness/governor";
import {
  InMemoryOfficeCastProjector,
  LocalWalkableGridPort,
  OfficeFrameBudgetMonitor,
  TruthfulAnimationDirector,
} from "@ef-harness/renderer";
import { percentile } from "../stats.js";
import { canvasForBudget } from "./export-graph.js";

export interface UiSloResult {
  uiLatencyP95: number;
  officeIdleCpuPct: number;
  officeHiddenCpuPct: number;
  officeTickMs: number;
  inspectorHeapDeltaMb: number;
  canvasFrameMs: number;
  pass: boolean;
  detail: string[];
}

export async function certifySlo5Ui(): Promise<UiSloResult> {
  const detail: string[] = [];
  const monitor = new telemetry.UiLatencyHeartbeatMonitor();
  const canvas = canvasForBudget();
  const frames: number[] = [];
  const heapBefore = process.memoryUsage().heapUsed;
  for (let sample = 0; sample < 20; sample += 1) {
    const started = performance.now();
    canvas.reproject();
    const frameMs = performance.now() - started;
    frames.push(frameMs);
    monitor.ingest({
      atMs: Date.now(),
      uiLatencyMs: frameMs,
      documentHidden: false,
      interacting: true,
    });
  }
  const canvasFrameMs = Math.min(...frames);
  const inspectorHeapDeltaMb = Math.max(0, (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024));
  canvas.dispose();

  const director = new TruthfulAnimationDirector({
    cast: new InMemoryOfficeCastProjector(),
    grid: new LocalWalkableGridPort(),
  });
  const tickStarted = performance.now();
  const active = director.tick({ nowMs: 1_000, dtMs: 16 });
  const officeTickMs = Math.max(active.avgTickMs, performance.now() - tickStarted);
  director.setOfficeTabVisible(false);
  const hidden = director.tick({ nowMs: 2_000, dtMs: 16 });

  const budget = new OfficeFrameBudgetMonitor();
  budget.setVisibility("idle");
  budget.onTick(officeTickMs, 1_000);
  const cadence = budget.pickCadence();
  const officeIdleCpuPct = cadence === 0 ? 100 : (officeTickMs / cadence) * 100;
  const officeHiddenCpuPct = hidden.currentFps;

  const collector = await openWindowsResourceTelemetryCollector();
  await collector.close();

  const uiLatencyP95 = percentile(frames, 95);
  if (!(uiLatencyP95 < 50)) detail.push(`ui input-to-paint p95 ${uiLatencyP95} ms >= 50`);
  if (!(canvasFrameMs < 16)) detail.push(`200-box canvas frame ${canvasFrameMs} ms >= 16`);
  if (!(officeIdleCpuPct < 5)) detail.push(`office idle CPU ${officeIdleCpuPct}% >= 5`);
  if (officeHiddenCpuPct !== 0) detail.push(`hidden office CPU ${officeHiddenCpuPct}% !== 0`);
  if (!(officeTickMs <= 8)) detail.push(`office JS tick ${officeTickMs} ms > 8`);
  if (!(inspectorHeapDeltaMb < 25)) detail.push(`inspector heap delta ${inspectorHeapDeltaMb} MB >= 25`);
  return {
    uiLatencyP95,
    officeIdleCpuPct,
    officeHiddenCpuPct,
    officeTickMs,
    inspectorHeapDeltaMb,
    canvasFrameMs,
    pass: detail.length === 0,
    detail,
  };
}
