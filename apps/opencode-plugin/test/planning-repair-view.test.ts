import { describe, expect, it } from "vitest";
import type { BackendState, EfStatus } from "../src/rpc.js";
import { LiveProgress } from "../src/server/live-progress.js";
import { catchUpLine } from "../src/server/catch-up.js";
import { EfTurns, type Storage } from "../src/server/turn.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import {
  PLAN_ACCEPT_WARNINGS_ACTION,
  PLAN_RETRY_ACTION,
  progressSpendUsd,
  reducePlanningRepair,
  statusLine,
} from "../src/gui/view-model.js";

const READY: BackendState = { state: "ready", attempt: 1, maxAutoAttempts: 4, reason: null, code: null, nextRetryAt: null, autoRetry: true };

const status = (spentMicroUsd: number | null): EfStatus => ({
  connected: true,
  directory: "/work/desktop",
  projectId: "p-desktop",
  title: "Desktop",
  phase: "planning",
  workers: 0,
  needsYou: 0,
  spentMicroUsd,
  building: false,
  sequence: 1,
  backend: READY,
  models: { known: true, roleModels: 1, connections: 0 },
  budget: { usdSpent: 0, usdLimit: null, allowancePct: null, parked: false, parkedReason: null },
});

const pass = (gapsBefore: number, gapsAfter: number, n = 1, max = 3) => ({
  type: "planning.repair.pass",
  payload: { pass: n, max, gapsBefore, gapsAfter },
});

const gap = (gapId: string, rule: string, label: string, state: string, rung: string) => ({
  type: "planning.gap",
  payload: { gapId, rule, featureId: "F-Auth", label, state, rung },
});

describe("planning repair block", () => {
  it("maps pass, gap, and file events onto the header block", () => {
    const block = reducePlanningRepair([
      pass(9, 2, 2, 3),
      gap("G2:F-Auth:login", "G2", "the /login page", "fixed", "auto"),
      gap("G4:F-Auth:link", "G4", "Checkout → Matches link", "fixing", "feature"),
      gap("G1:F-Cities:shape", "G1", "Cities API: contract shape", "left", "architect"),
      { type: "planning.files_changed", payload: { files: ["tasks/012-login-route.md", "features/F-Auth.json"] } },
    ]);
    expect(block.passLine).toBe("Checking plan · pass 2 of 3");
    expect(block.gapsSummary).toBe("Gaps: 9 found → 2 left");
    expect(block.gaps.map((row) => row.line)).toEqual([
      "✓ /login page: route file added (auto)",
      "⟳ Checkout → Matches link (fixing)",
      "✗ Cities API: contract shape (asking architect)",
    ]);
    expect(block.filesLine).toBe("Files changed: tasks/012-login-route.md, features/F-Auth.json");
  });

  it("changes a gap from found to fixed", () => {
    const found = reducePlanningRepair([pass(1, 1), gap("G2:login", "G2", "the /login page", "found", "auto")]);
    expect(found.gaps[0]?.line).toBe("· /login page (found)");
    const fixed = reducePlanningRepair([
      pass(1, 0),
      gap("G2:login", "G2", "the /login page", "found", "auto"),
      gap("G2:login", "G2", "the /login page", "fixed", "auto"),
    ]);
    expect(fixed.gaps).toHaveLength(1);
    expect(fixed.gaps[0]?.state).toBe("fixed");
    expect(fixed.gaps[0]?.line).toBe("✓ /login page: route file added (auto)");
  });

  it("shows Retry and Accept with warnings on stop, and disables Accept while a non-G4/G5 gap remains", () => {
    const blocked = reducePlanningRepair([
      pass(9, 2, 3, 3),
      gap("G4:link", "G4", "Checkout → Matches link", "left", "feature"),
      gap("G1:shape", "G1", "Cities API: contract shape", "left", "architect"),
    ]);
    expect(blocked.stopped?.text).toBe("Planning stopped after 3 passes · 2 gaps left");
    expect(blocked.stopped?.retry).toEqual({ actionId: PLAN_RETRY_ACTION, label: "Retry", enabled: true });
    expect(blocked.stopped?.accept).toEqual({ actionId: PLAN_ACCEPT_WARNINGS_ACTION, label: "Accept with warnings", enabled: false });

    const warningsOnly = reducePlanningRepair([
      pass(4, 2, 3, 3),
      gap("G4:link", "G4", "Checkout → Matches link", "left", "auto"),
      gap("G5:check", "G5", "login button check", "left", "task"),
    ]);
    expect(warningsOnly.stopped?.retry.enabled).toBe(true);
    expect(warningsOnly.stopped?.accept.enabled).toBe(true);
    expect(warningsOnly.stopped?.accept.actionId).toBe(PLAN_ACCEPT_WARNINGS_ACTION);
  });
});

describe("repair chat lines and the shared project spend", () => {
  it("writes a pass start, a pass end, and the gap line", () => {
    const progress = new LiveProgress();
    const lines = [
      ...progress.ingest({ seq: 1, type: "planning.repair.pass", payload: { pass: 1, max: 3, gapsBefore: 9, gapsAfter: 9 } }),
      ...progress.ingest({ seq: 2, type: "planning.gap", payload: { gapId: "G2:login", rule: "G2", featureId: "F", label: "the /login page", state: "fixing", rung: "auto" } }),
    ];
    expect(lines).toEqual([
      "Plan check found 9 gaps. Fixing them: pass 1 of 3",
      "Pass 1 of 3 done. Gaps: 9 found → 9 left",
      "⟳ /login page (fixing)",
    ]);
  });

  it("does not render $0.00 so far when spend is unknown, and shows the same known project total in the header and the progress line", () => {
    const unknown = progressSpendUsd({ spentMicroUsd: null });
    expect(unknown).toBeNull();
    const hidden = new LiveProgress({ costUsd: () => unknown });
    hidden.ingest({ seq: 1, type: "model.thinking.started", payload: { callId: "c", label: "Planner" } });
    const unknownLine = hidden.ingest({ seq: 2, type: "model.thinking.completed", payload: { callId: "c", outputTokens: 10, status: "completed" } })[0] ?? "";
    expect(unknownLine).not.toContain("$0.00");
    expect(catchUpLine({ features: null, task: null, stage: "planning", costUsd: unknown })).not.toContain("$0.00");

    const micro = 4_310_000;
    const usd = progressSpendUsd({ spentMicroUsd: micro });
    expect(usd?.toFixed(2)).toBe("4.31");
    expect(statusLine(status(micro))).toContain("$4.31");
    const known = new LiveProgress({ costUsd: () => usd });
    known.ingest({ seq: 3, type: "model.thinking.started", payload: { callId: "c2", label: "Planner" } });
    const knownLine = known.ingest({ seq: 4, type: "model.thinking.completed", payload: { callId: "c2", outputTokens: 10, status: "completed" } })[0] ?? "";
    expect(knownLine).toContain("$4.31 so far");
    expect(catchUpLine({ features: null, task: null, stage: "planning", costUsd: usd })).toContain("$4.31 so far");
  });
});

describe("repair stop card actions", () => {
  function memoryStorage(): Storage {
    const map = new Map<string, unknown>();
    return {
      get: async (key) => map.get(key),
      set: async (key, value) => {
        map.set(key, value);
      },
    };
  }

  function fake() {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const client = {
      connected: true,
      sequence: 1,
      projectScope: null,
      call: async (method: string, params: Record<string, unknown> = {}) => {
        calls.push({ method, params });
        if (method === "projects.summary") return { projects: [{ projectId: "proj-1", workspaceDir: "/repo", title: "Repo", phase: "planning" }] };
        if (method === "plan.retry") return { triggered: true, message: "Planning restarted." };
        if (method === PLAN_ACCEPT_WARNINGS_ACTION) throw new Error("method not found");
        return {};
      },
      on: () => undefined,
      off: () => undefined,
      registerHost: () => undefined,
    } as unknown as HarnessdClient;
    const turns = new EfTurns(client, new ProjectMap(client, "/repo", () => undefined), memoryStorage(), () => undefined);
    return { turns, calls };
  }

  it("Retry calls plan.retry, and a disabled Accept does not call plan.acceptWarnings", async () => {
    const { turns, calls } = fake();
    const offered = await turns.repairStopOffer("Planning stopped after 3 passes · 2 gaps left", "repair:p", false);
    const labels = offered.question?.input.questions[0]?.options.map((option) => option.label);
    expect(labels).toEqual(["Retry", "Accept with warnings"]);
    const toolCallId = offered.question?.toolCallId ?? "";

    await turns.answers("ses-1", toolCallId, "Accept with warnings");
    expect(calls.map((call) => call.method)).not.toContain(PLAN_ACCEPT_WARNINGS_ACTION);

    await turns.answers("ses-1", `${toolCallId}-retry`, "Retry");
    const again = await turns.repairStopOffer("Planning stopped after 3 passes · 2 gaps left", "repair:p2", false);
    await turns.answers("ses-1", again.question?.toolCallId ?? "", "Retry");
    expect(calls.filter((call) => call.method === PLAN_RETRY_ACTION)).toHaveLength(1);
  });

  it("an enabled Accept sends plan.acceptWarnings and does not report success when the daemon rejects it", async () => {
    const { turns, calls } = fake();
    const offered = await turns.repairStopOffer("Planning stopped after 3 passes · 2 gaps left", "repair:ok", true);
    const outcome = await turns.answers("ses-1", offered.question?.toolCallId ?? "", "Accept with warnings");
    expect(calls.map((call) => call.method)).toContain(PLAN_ACCEPT_WARNINGS_ACTION);
    expect(outcome.text).toContain("was not applied");
    expect(outcome.text).not.toContain("Accepted with warnings");
  });
});
