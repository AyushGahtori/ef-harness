// covers: AREA-RUNTIME — permission budget under a slow clock: the decision keeps its result
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LocalSupervisionPolicy,
  assertPermissionBudget,
  createOverBudgetWarner,
  type PermissionBudgetWarning,
  type SupervisionContext,
} from "../../src/acp/index.js";
import type { PolicyDecision, SupervisionRequest } from "../../src/acp/types.js";

/**
 * The 2 ms permission budget is telemetry in production: an over-budget decision keeps its result and is reported, and
 * never throws. Strict mode (tests only) still throws, so the budget can be asserted where it matters.
 */

/**
 * A simulated clock for one decision: the policy reads it once at the start and once at the end, so the decision takes
 * exactly `elapsedMs`, however loaded the real machine is.
 */
function slowClock(elapsedMs: number): () => number {
  let reads = 0;
  return () => {
    reads += 1;
    return reads % 2 === 1 ? 0 : elapsedMs;
  };
}

let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-acp-budget-"));
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export {};\n", "utf8");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function context(): SupervisionContext {
  return { worktreeRoot: root, writeScope: ["src/**"], mode: "wrapped", homeDir: os.homedir() };
}

describe("permission budget under a slow clock: the decision keeps its result", () => {
  it("an over-budget allow is returned unchanged, and a warning names the kind and the time", () => {
    const warnings: PermissionBudgetWarning[] = [];
    const policy = new LocalSupervisionPolicy({ now: slowClock(7.5), onOverBudget: (warning) => warnings.push(warning) });

    const decision = policy.decide(context(), { kind: "read", path: path.join(root, "src", "app.ts") });

    expect(decision).toEqual({ effect: "allow", elapsedMs: 7.5 });
    expect(warnings).toEqual([{ kind: "read", elapsedMs: 7.5, budgetMs: 2 }]);
  });

  it("an over-budget deny keeps its reason and still reports the warning", () => {
    const warnings: PermissionBudgetWarning[] = [];
    const policy = new LocalSupervisionPolicy({ now: slowClock(4), onOverBudget: (warning) => warnings.push(warning) });

    const decision = policy.decide(context(), { kind: "read", path: path.join(os.homedir(), ".ssh", "id_ed25519") });

    expect(decision).toEqual({ effect: "deny", reason: "credential path is denied", elapsedMs: 4 });
    expect(warnings).toEqual([{ kind: "read", elapsedMs: 4, budgetMs: 2 }]);
  });

  it("with no sink, the default logs one warning line on the console and does not throw", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const policy = new LocalSupervisionPolicy({ now: slowClock(7.5) });

    const decision = policy.decide(context(), { kind: "edit", path: path.join(root, "src", "app.ts") });

    expect(decision).toEqual({ effect: "allow", elapsedMs: 7.5 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toBe(
      "[acp] permission decision over the 2 ms budget: edit took 7.500 ms",
    );
  });

  it("a decision within the budget is not reported", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const warnings: PermissionBudgetWarning[] = [];
    const policy = new LocalSupervisionPolicy({ now: slowClock(1.5), onOverBudget: (warning) => warnings.push(warning) });

    const decision = policy.decide(context(), { kind: "read", path: path.join(root, "src", "app.ts") });

    expect(decision).toEqual({ effect: "allow", elapsedMs: 1.5 });
    expect(warnings).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("a sink that throws cannot fail the decision", () => {
    const policy = new LocalSupervisionPolicy({
      now: slowClock(7.5),
      onOverBudget: () => {
        throw new Error("telemetry is down");
      },
    });

    expect(() => policy.decide(context(), { kind: "read", path: path.join(root, "src", "app.ts") })).not.toThrow();
    expect(policy.decide(context(), { kind: "read", path: path.join(root, "src", "app.ts") }).effect).toBe("allow");
  });
});

describe("assertPermissionBudget: production reports, strict mode (tests) throws", () => {
  const slow: PolicyDecision = { effect: "allow", elapsedMs: 7.5 };

  it("strict mode throws the 2 ms target on an over-budget decision", () => {
    expect(() => assertPermissionBudget(slow, { kind: "read", strict: true })).toThrow(
      "supervision exceeded 2 ms (7.500 ms)",
    );
  });

  it("strict mode passes at the budget and returns the decision", () => {
    const atBudget: PolicyDecision = { effect: "allow", elapsedMs: 2 };
    expect(assertPermissionBudget(atBudget, { kind: "read", strict: true })).toBe(atBudget);
  });

  it("without strict, an over-budget decision is returned unchanged and reported with its kind", () => {
    const warnings: PermissionBudgetWarning[] = [];
    const deny: PolicyDecision = { effect: "deny", reason: "x", elapsedMs: 3 };

    const returned = assertPermissionBudget(deny, { kind: "edit", onOverBudget: (warning) => warnings.push(warning) });

    expect(returned).toBe(deny);
    expect(warnings).toEqual([{ kind: "edit", elapsedMs: 3, budgetMs: 2 }]);
  });
});

describe("the default warning sink: at most one line per decision kind per 60 s", () => {
  /** A warner on a fake clock that writes into `lines`. */
  function fakeWarner() {
    let at = 0;
    const lines: string[] = [];
    const warner = createOverBudgetWarner({ now: () => at, write: (line) => lines.push(line) });
    return {
      warner,
      lines,
      at: (ms: number) => {
        at = ms;
      },
    };
  }

  const warning = (kind: PermissionBudgetWarning["kind"]): PermissionBudgetWarning => ({ kind, elapsedMs: 5, budgetMs: 2 });

  it("writes one line per kind, counts what it suppresses, and reports the count on the next line", () => {
    const { warner, lines, at } = fakeWarner();

    at(0);
    warner(warning("read"));
    expect(lines).toEqual(["[acp] permission decision over the 2 ms budget: read took 5.000 ms"]);

    at(1_000);
    for (let index = 0; index < 4; index += 1) warner(warning("read"));
    at(2_000);
    warner(warning("edit")); // another kind is not held back by the read window
    expect(lines).toHaveLength(2);

    at(59_999);
    warner(warning("read"));
    expect(lines).toHaveLength(2);

    at(60_000); // the window has elapsed: the next read line says how many were suppressed (4 + 1)
    warner(warning("read"));
    expect(lines[2]).toBe(
      "[acp] permission decision over the 2 ms budget: read took 5.000 ms (+5 suppressed since the last line)",
    );

    at(60_500);
    warner(warning("read"));
    expect(lines).toHaveLength(3);
  });

  it("the default sink used without an explicit one logs a burst of one kind once, not per decision", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const slow: PolicyDecision = { effect: "allow", elapsedMs: 9 };

    assertPermissionBudget(slow, { kind: "mcp" });
    assertPermissionBudget(slow, { kind: "mcp" });
    assertPermissionBudget(slow, { kind: "mcp" });

    expect(warn).toHaveBeenCalledTimes(1);
  });
});

/** A clock whose two reads around one decision differ by `elapsedMs`, so every decision takes exactly that long. */
function steppingClock(elapsedMs: number): () => number {
  let reads = 0;
  return () => {
    reads += 1;
    return reads % 2 === 1 ? 0 : elapsedMs;
  };
}

/** One request of every kind the policy decides, covering allow, deny, and redirect outcomes. */
function requestSet(): SupervisionRequest[] {
  return [
    { kind: "read", path: path.join(root, "src", "app.ts") },
    { kind: "read", path: path.join(os.homedir(), ".ssh", "id_ed25519") },
    { kind: "edit", path: path.join(root, "src", "app.ts") },
    { kind: "edit", path: path.join(root, "README.md") },
    { kind: "write", path: path.join(root, "src", "app.ts") },
    { kind: "delete", path: path.join(root, "src", "app.ts") },
    { kind: "shell", command: "git push --force origin main" },
    { kind: "shell", command: "vitest run" },
    { kind: "mcp", tool: "kb.search" },
    { kind: "mcp", tool: "git.commit" },
    { kind: "web", url: "https://example.com" },
  ];
}

describe("injected clock: the same decision on a fast or a slow clock", () => {
  it("every request kind gets the same effect and reason on a 0.1 ms clock and a 50 ms clock", () => {
    const fastWarnings: PermissionBudgetWarning[] = [];
    const slowLines: string[] = [];
    const fast = new LocalSupervisionPolicy({ now: steppingClock(0.1), onOverBudget: (warning) => fastWarnings.push(warning) });
    const slow = new LocalSupervisionPolicy({
      now: steppingClock(50),
      onOverBudget: createOverBudgetWarner({ now: () => 0, write: (line) => slowLines.push(line) }),
    });

    for (const request of requestSet()) {
      const quick = fast.decide(context(), request);
      const late = slow.decide(context(), request);
      expect(late.effect, JSON.stringify(request)).toBe(quick.effect);
      expect("reason" in late ? late.reason : null, JSON.stringify(request)).toBe(
        "reason" in quick ? quick.reason : null,
      );
      expect(quick.elapsedMs).toBe(0.1);
      expect(late.elapsedMs).toBe(50);
    }
    expect(fastWarnings).toEqual([]);
    // One warning line per request kind inside the window: seven distinct kinds, so seven lines.
    expect(slowLines).toHaveLength(new Set(requestSet().map((request) => request.kind)).size);
  });
});

describe("injected clock: load", () => {
  it("1,000 back-to-back decisions on a slow clock: none throws, every result matches a fast clock, and warnings are rate limited", () => {
    const at = { now: 0 };
    const lines: string[] = [];
    const warner = createOverBudgetWarner({ now: () => at.now, write: (line) => lines.push(line) });
    const slow = new LocalSupervisionPolicy({ now: slowClock(7.5), onOverBudget: warner });
    const fast = new LocalSupervisionPolicy({ now: steppingClock(0.1) });
    const cycle: SupervisionRequest[] = [
      { kind: "read", path: path.join(root, "src", "app.ts") },
      { kind: "edit", path: path.join(root, "src", "app.ts") },
      { kind: "shell", command: "vitest run" },
      { kind: "mcp", tool: "kb.search" },
    ];

    for (let index = 0; index < 1_000; index += 1) {
      const request = cycle[index % cycle.length] as SupervisionRequest;
      const hot = slow.decide(context(), request);
      const cool = fast.decide(context(), request);
      expect(hot.effect).toBe(cool.effect);
      expect(hot.elapsedMs).toBe(7.5);
    }

    // Four kinds, all inside the first window: four lines, not one thousand.
    expect(lines).toEqual([
      "[acp] permission decision over the 2 ms budget: read took 7.500 ms",
      "[acp] permission decision over the 2 ms budget: edit took 7.500 ms",
      "[acp] permission decision over the 2 ms budget: shell took 7.500 ms",
      "[acp] permission decision over the 2 ms budget: mcp took 7.500 ms",
    ]);

    // The next read after the window reports the 249 reads that were suppressed in between.
    at.now = 60_000;
    slow.decide(context(), cycle[0] as SupervisionRequest);
    expect(lines[4]).toBe(
      "[acp] permission decision over the 2 ms budget: read took 7.500 ms (+249 suppressed since the last line)",
    );
    expect(lines).toHaveLength(5);
  });
});

describe("clock edge cases: a backwards, throwing, or unreadable clock", () => {
  it("a clock that goes backwards reads as zero elapsed, never negative, and warns nothing", () => {
    const readings = [100, 40];
    let next = 0;
    const warnings: PermissionBudgetWarning[] = [];
    const policy = new LocalSupervisionPolicy({
      now: () => readings[Math.min(next++, readings.length - 1)] as number,
      onOverBudget: (warning) => warnings.push(warning),
    });

    const decision = policy.decide(context(), { kind: "read", path: path.join(root, "src", "app.ts") });

    expect(decision).toEqual({ effect: "allow", elapsedMs: 0 });
    expect(warnings).toEqual([]);
  });

  it("a warner whose clock steps backwards restarts its window instead of going silent", () => {
    let at = 100_000;
    const lines: string[] = [];
    const warner = createOverBudgetWarner({ now: () => at, write: (line) => lines.push(line) });
    const warning: PermissionBudgetWarning = { kind: "read", elapsedMs: 5, budgetMs: 2 };

    warner(warning); // written at 100 000
    at = 1_000; // the clock jumps back
    warner(warning); // a backwards clock restarts the window: written
    expect(lines).toHaveLength(2);
    at = 1_500;
    warner(warning); // inside the restarted window: suppressed
    expect(lines).toHaveLength(2);
    at = 61_000;
    warner(warning); // the window has elapsed: written, with one suppressed
    expect(lines[2]).toBe(
      "[acp] permission decision over the 2 ms budget: read took 5.000 ms (+1 suppressed since the last line)",
    );
  });

  it("a clock that throws or reads NaN counts as zero elapsed and cannot fail the decision", () => {
    const warnings: PermissionBudgetWarning[] = [];
    const throwing = new LocalSupervisionPolicy({
      now: () => {
        throw new Error("clock is unavailable");
      },
      onOverBudget: (warning) => warnings.push(warning),
    });
    const unreadable = new LocalSupervisionPolicy({ now: () => Number.NaN, onOverBudget: (warning) => warnings.push(warning) });

    expect(throwing.decide(context(), { kind: "read", path: path.join(root, "src", "app.ts") })).toEqual({
      effect: "allow",
      elapsedMs: 0,
    });
    expect(unreadable.decide(context(), { kind: "read", path: path.join(root, "src", "app.ts") })).toEqual({
      effect: "allow",
      elapsedMs: 0,
    });
    expect(warnings).toEqual([]);
  });
});

describe("budget configuration and missing logger", () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "a budget of %s is rejected at construction, never during a decision",
    (budgetMs) => {
      expect(() => new LocalSupervisionPolicy({ budgetMs })).toThrow(RangeError);
    },
  );

  it("a configured budget replaces the default for the warning", () => {
    const warnings: PermissionBudgetWarning[] = [];
    const loose = new LocalSupervisionPolicy({ now: slowClock(7.5), budgetMs: 10, onOverBudget: (w) => warnings.push(w) });
    const tight = new LocalSupervisionPolicy({ now: slowClock(7.5), budgetMs: 5, onOverBudget: (w) => warnings.push(w) });

    expect(loose.decide(context(), { kind: "read", path: path.join(root, "src", "app.ts") }).effect).toBe("allow");
    expect(warnings).toEqual([]);
    tight.decide(context(), { kind: "read", path: path.join(root, "src", "app.ts") });
    expect(warnings).toEqual([{ kind: "read", elapsedMs: 7.5, budgetMs: 5 }]);
  });

  it("with no logger attached and a console that throws, the decision is still returned", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {
      throw new Error("stderr is closed");
    });
    const policy = new LocalSupervisionPolicy({ now: slowClock(7.5) });

    expect(policy.decide(context(), { kind: "read", path: path.join(root, "src", "app.ts") })).toEqual({
      effect: "allow",
      elapsedMs: 7.5,
    });
  });

  it("a decision made from inside the warning sink returns its own result, and the outer decision is unchanged", () => {
    const inner = new LocalSupervisionPolicy({ now: steppingClock(0.1) });
    const nested: PolicyDecision[] = [];
    const outer = new LocalSupervisionPolicy({
      now: slowClock(7.5),
      onOverBudget: () => {
        nested.push(inner.decide(context(), { kind: "shell", command: "vitest run" }));
      },
    });

    const decision = outer.decide(context(), { kind: "read", path: path.join(root, "src", "app.ts") });

    expect(decision).toEqual({ effect: "allow", elapsedMs: 7.5 });
    expect(nested).toEqual([
      { effect: "redirect", via: "harness.run", reason: "shell runs only through harness.run", elapsedMs: 0.1 },
    ]);
  });
});
