import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FakeDualClock } from "../../src/m0/clock.js";
import { SimEventLoop } from "../../src/m0/event-loop.js";
import { FakeModelAdapter, MODEL_OUTCOMES, scriptedCompletion } from "../../src/m0/fake-model.js";
import { CrashFaultInjector, CrashSignal, FAULT_POINTS } from "../../src/m0/faults.js";
import { measureM0Performance } from "../../src/m0/perf.js";
import { renderM0ExitReport } from "../../src/m0/report.js";
import { runReplayCli } from "../../src/m0/replay-cli.js";
import { DeterministicSeededRng } from "../../src/m0/rng.js";
import { M0KernelSimulator, runSimulation } from "../../src/m0/simulator.js";
import { runSweep } from "../../src/m0/sweep.js";
import { SimTrace } from "../../src/m0/trace.js";
import type { SweepReport } from "../../src/m0/sweep.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourceDir = path.resolve(here, "../../src/m0");

describe("deterministic core", () => {
  it("reproduces one SplitMix stream from a seed", () => {
    const left = new DeterministicSeededRng(42);
    const right = new DeterministicSeededRng(42n);
    const values = [left.nextUint32(), left.nextInt(1, 50), left.nextDouble(), left.pick(["a", "b", "c"])];
    expect([right.nextUint32(), right.nextInt(1, 50), right.nextDouble(), right.pick(["a", "b", "c"])]).toEqual(values);
    expect(new DeterministicSeededRng(7).nextUint32()).not.toBe(values[0]);
    const forkA = new DeterministicSeededRng(9).fork("model");
    const forkB = new DeterministicSeededRng(9).fork("model");
    expect(forkA.nextUint64()).toBe(forkB.nextUint64());
  });

  it("keeps monotonic time still across a wall-clock sleep", () => {
    const clock = new FakeDualClock(1_700_000_000_000);
    clock.advance(25);
    clock.sleepJump(3_600_000);
    expect(clock.monoMs()).toBe(25);
    expect(clock.wallMs()).toBe(1_700_000_000_000 + 25 + 3_600_000);
  });

  it("orders events by monotonic time and then sequence", () => {
    const clock = new FakeDualClock();
    const trace = new SimTrace();
    const loop = new SimEventLoop(clock, trace, undefined);
    const seen: string[] = [];
    loop.schedule(10, "timer", () => seen.push("timer"));
    loop.schedule(0, "worker_tick", () => seen.push("worker"));
    loop.schedule(0, "grant_message", () => seen.push("grant"));
    loop.schedule(5, "sleep_jump", () => {
      clock.sleepJump(3_600_000);
      seen.push("sleep");
    });
    loop.run(() => undefined);
    expect(seen).toEqual(["worker", "grant", "sleep", "timer"]);
    expect(clock.monoMs()).toBe(10);
    expect(clock.wallMs()).toBeGreaterThan(clock.monoMs());
  });

  it("covers every scripted model outcome without leaving the process", () => {
    const script = MODEL_OUTCOMES.map((kind, index) => scriptedCompletion(kind, index % 2 === 0));
    const adapter = new FakeModelAdapter(new DeterministicSeededRng(1), new FakeDualClock(), script);
    const kinds = MODEL_OUTCOMES.map((_, index) => adapter.complete({ attempt: "A", step: index }).kind);
    expect(kinds).toEqual([...MODEL_OUTCOMES]);
    const seededA = new FakeModelAdapter(new DeterministicSeededRng(99), new FakeDualClock());
    const seededB = new FakeModelAdapter(new DeterministicSeededRng(99), new FakeDualClock());
    const first = seededA.complete({ attempt: "A", step: 1 });
    const second = seededB.complete({ attempt: "A", step: 1 });
    expect(second).toEqual(first);
    expect(first.raw.includes("sk_")).toBe(false);
  });

  it("fires each armed fault once", () => {
    expect(FAULT_POINTS).toHaveLength(8);
    for (const point of FAULT_POINTS) {
      const injector = new CrashFaultInjector(point);
      expect(() => injector.hit(point)).toThrow(CrashSignal);
      expect(injector.fired()).toBe(point);
      expect(() => injector.hit(point)).not.toThrow();
    }
  });

  it("does not read the wall clock or the process random source", () => {
    const banned = [/Date\.now\(/, /Math\.random\(/, /crypto\.randomUUID\(/];
    const files = fs.readdirSync(sourceDir).filter((name) => name.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(10);
    for (const name of files) {
      const text = fs.readFileSync(path.join(sourceDir, name), "utf8");
      for (const pattern of banned) expect(text).not.toMatch(pattern);
    }
  });
});

describe("kernel simulation", () => {
  it("renders a blocked report and a passing report shape", () => {
    const empty = emptyReport();
    const blocked = renderM0ExitReport(empty, { seed42: "a".repeat(64), seed1337: "b".repeat(64) });
    expect(blocked).toContain("M1 BLOCKED");
    expect(blocked).toContain("p50");
    expect(blocked).toContain("before_begin_immediate");
    const passed = renderM0ExitReport(
      {
        ...empty,
        passed: 10_000,
        failed: 0,
        total: 10_000,
        faultCounts: Object.fromEntries(FAULT_POINTS.map((point) => [point, 1250])) as SweepReport["faultCounts"],
      },
      { seed42: "a".repeat(64), seed1337: "b".repeat(64) },
    );
    expect(passed).toContain("10,000/10,000");
    expect(passed).toContain("M1 UNLOCKED");
  });

  it("replays a seed from the CLI entry point", async () => {
    const logs: string[] = [];
    const original = console.log;
    console.log = (line?: unknown) => {
      logs.push(String(line));
    };
    try {
      const code = await runReplayCli(["--seed", "1337"]);
      expect(code).toBe(0);
      expect(logs.join("\n")).toContain("PASS");
      expect(logs.join("\n")).toContain("sha256=");
    } finally {
      console.log = original;
    }
  });
});

function emptyReport(): SweepReport {
  return {
    runs: [],
    passed: 0,
    failed: 1,
    total: 1,
    violations: [{ seed: 1, violations: ["sample"] }],
    faultCounts: Object.fromEntries(FAULT_POINTS.map((point) => [point, 0])) as SweepReport["faultCounts"],
    p50Ms: 0.1,
    p95Ms: 0.2,
    p99Ms: 0.3,
    lostWork: 0,
    duplicatedWork: 0,
    doubleSpent: 0,
    drift: 0,
  };
}
