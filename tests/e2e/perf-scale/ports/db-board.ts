import fs from "node:fs";
import path from "node:path";
import { bindCoordinatorWriteQueue, openProjectStateDb } from "@ef-harness/db";
import {
  BoardCockpitView,
  type BoardTaskRecord,
} from "@ef-harness/renderer";
import { median, peakRssMb, summarize } from "../stats.js";

export const DB_WORKERS = 50;
export const DB_ROUNDS = 8;
export const DB_SCENARIO_WINDOW_SEC = 60;
export const BOARD_TASKS = 500;
export const BOARD_REQUIREMENTS_PER_TASK = 10;
export const BOARD_WINDOW = 24;
export const BOARD_DELTA_HZ = 30;

export interface DbSloResult {
  samples: readonly number[];
  p50: number;
  p95: number;
  p99: number;
  busy: number;
  walStalls: number;
  peakRssMb: number;
  pass: boolean;
  detail: string[];
}

export interface BoardSloResult {
  initialMs: number;
  frameSamples: readonly number[];
  p50: number;
  p95: number;
  medianMs: number;
  pass: boolean;
  detail: string[];
  tasks: number;
  requirements: number;
}

function isBusy(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = "code" in error ? String(error.code) : "";
  return code.includes("BUSY") || error.message.includes("SQLITE_BUSY") || error.message.includes("database is locked");
}

function judgeDb(samples: readonly number[], busy: number, walStalls: number, peakRss: number): Pick<
  DbSloResult,
  "p50" | "p95" | "p99" | "pass" | "detail"
> {
  const summary = summarize(samples);
  const detail: string[] = [];
  if (!(summary.p99 < 50)) detail.push(`write p99 ${summary.p99} ms >= 50`);
  if (busy !== 0) detail.push(`SQLITE_BUSY count ${busy}`);
  if (walStalls !== 0) detail.push(`WAL bloat stalls ${walStalls}`);
  if (!(peakRss < 250)) detail.push(`daemon RSS peak ${peakRss} MB >= 250`);
  return { ...summary, pass: detail.length === 0, detail };
}

function judgeBoard(frameSamples: readonly number[]): Pick<BoardSloResult, "p50" | "p95" | "medianMs" | "pass" | "detail"> {
  const summary = summarize(frameSamples);
  const medianMs = median(frameSamples);
  const detail: string[] = [];
  if (!(medianMs < 10)) detail.push(`board frame median ${medianMs} ms >= 10`);
  if (!(summary.p95 < 10)) detail.push(`board frame p95 ${summary.p95} ms >= 10`);
  return { ...summary, medianMs, pass: detail.length === 0, detail };
}

function taskRecord(index: number): BoardTaskRecord {
  return {
    taskId: `T-${index}`,
    feature: "notes",
    state: "READY",
    level: "task",
    title: `Task ${index}`,
    agentId: "agent-1",
    connectionId: "conn-1",
    connectionLabel: "local",
    providerId: "local",
    holderAttempt: null,
    submissionPending: false,
    holds: [],
    openInboxItemId: null,
    inboxNeed: null,
    inboxBlockedTaskIds: [],
    blockedBy: [],
    mergeBehindCount: null,
    mergeBehindLabel: null,
    activity: "none",
    reviewer: null,
    poolPhase: null,
    runSlot: null,
    runSlotCapacity: null,
    queuePosition: null,
    queueBlocker: null,
    runningCommand: null,
    elapsedSeconds: null,
    verifyFlow: null,
    retry: null,
    retryMax: null,
    hint: null,
    statusEvent: null,
    requirementCount: BOARD_REQUIREMENTS_PER_TASK,
    updatedAtMs: 1,
    acceptedLabel: null,
    spendLabel: null,
  };
}

export async function certifySlo1WorkersDb(dbPath: string): Promise<DbSloResult> {
  const root = path.dirname(dbPath);
  fs.mkdirSync(root, { recursive: true });
  const state = openProjectStateDb({ projectId: `c78-slo1-${path.basename(root)}`, rootDir: root });
  const queue = bindCoordinatorWriteQueue(state, {
    coalesceWindowMs: 0,
    pruneIntervalMs: Number.POSITIVE_INFINITY,
  });
  const samples: number[] = [];
  let busy = 0;
  const rssBefore = peakRssMb();
  try {
    state.writer.pragma("cache_size = -2048");
    const workers = Array.from({ length: DB_WORKERS }, async (_, worker) => {
      for (let round = 0; round < DB_ROUNDS; round += 1) {
        const started = performance.now();
        try {
          await queue.submitOperation({
            opId: `slo1-${worker}-${round}`,
            kind: "perf-write",
            request: { worker, round },
            priority: "runtime",
            execute(tx) {
              tx.exec(
                `INSERT INTO meta (key, value) VALUES ('perf-${worker}', '${round}') ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
              );
              return { worker, round };
            },
          });
        } catch (error) {
          if (isBusy(error)) busy += 1;
          else throw error;
        }
        samples.push(Math.max(0, performance.now() - started));
      }
    });
    await Promise.all(workers);
    const walPath = `${state.databasePath}-wal`;
    const walBytes = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
    const walStalls = walBytes > 64 * 1024 * 1024 ? 1 : 0;
    const peakRss = Math.max(rssBefore, peakRssMb());
    const judged = judgeDb(samples, busy, walStalls, peakRss);
    if (!judged.pass) {
      // One slow round of the eight, or all of them: a pause of the disk, or the queue itself.
      const rounds = Array.from({ length: DB_ROUNDS }, (_, round) => Math.max(...samples.slice(round * DB_WORKERS, (round + 1) * DB_WORKERS)).toFixed(0));
      judged.detail.push(`slowest write of each round: ${rounds.join(", ")} ms`);
    }
    return { samples, busy, walStalls, peakRssMb: peakRss, ...judged };
  } finally {
    await queue.drainAndClose();
    state.close();
  }
}

export function certifySlo2Board(): BoardSloResult {
  const tasks = Array.from({ length: BOARD_TASKS }, (_, index) => taskRecord(index));
  const view = new BoardCockpitView({
    tasks,
    capacity: {
      thinkingUsed: 0,
      thinkingCapacity: 4,
      runSlotsUsed: 0,
      runSlotsCapacity: 2,
      verifierRunSlots: 1,
      workerRunSlots: 2,
      runSlotQueueDepth: 0,
      mergeQueueIdle: true,
      mergeQueueDetail: "idle",
    },
    inspector: { open() { return undefined; } },
    actions: { perform() { return undefined; } },
    health: { signalsFor() { return []; } },
    theme: "light",
    viewportHeightPx: 800,
    overscanPx: 200,
  });
  const frameSamples: number[] = [];
  const initialStarted = performance.now();
  view.snapshot();
  const initialMs = performance.now() - initialStarted;
  frameSamples.push(initialMs);
  for (let burst = 0; burst < 20; burst += 1) {
    const started = performance.now();
    view.snapshot();
    frameSamples.push(performance.now() - started);
  }
  const requirements = tasks.reduce((sum, task) => sum + task.requirementCount, 0);
  const judged = judgeBoard(frameSamples);
  return { initialMs, frameSamples, tasks: tasks.length, requirements, ...judged };
}

export function certifyInjectedDb(p99Ms: number, busy = 0): DbSloResult {
  const samples = Array.from({ length: 100 }, () => p99Ms);
  const judged = judgeDb(samples, busy, 0, 200);
  return { samples, busy, walStalls: 0, peakRssMb: 200, ...judged };
}

export function certifyInjectedBoard(medianMs: number, p95Ms: number): BoardSloResult {
  const frameSamples = Array.from({ length: 100 }, (_, index) => (index >= 80 ? p95Ms : medianMs));
  const judged = judgeBoard(frameSamples);
  return {
    initialMs: medianMs,
    frameSamples,
    tasks: BOARD_TASKS,
    requirements: BOARD_TASKS * BOARD_REQUIREMENTS_PER_TASK,
    ...judged,
  };
}
