import { describe, expect, it } from "vitest";
import type { DiscoveryQaEntry, EfStatus } from "../src/rpc.js";
import {
  SWARM_PAGE_LIMIT,
  contextFillIn,
  readContextFill,
  readDiscoveryQaEntries,
} from "../src/server/context-panel.js";
import {
  answerDraft,
  costLine,
  fillLine,
  fillPercent,
  questionRows,
  stageAndPhaseLine,
} from "../src/gui/context-panel-view.js";
import { pillView } from "../src/gui/view-model.js";

/** The EF Context panel: the swarm fill, the discovery questions, and the lines the section shows. */

const envelope = (seq: number, event: Record<string, unknown>) => ({ seq, projectId: "p1", event });

function status(overrides: Partial<EfStatus> = {}): EfStatus {
  return {
    connected: true,
    directory: "C:/work/app",
    projectId: "p1",
    title: "Ledger app",
    phase: "planning",
    workers: 0,
    needsYou: 0,
    spentMicroUsd: 20_000,
    building: false,
    sequence: 1,
    backend: {
      state: "ready",
      attempt: 1,
      maxAutoAttempts: 3,
      reason: null,
      code: null,
      nextRetryAt: null,
      autoRetry: true,
    },
    models: { known: true, roleModels: 1, connections: 1 },
    budget: {
      usdSpent: 0.02,
      usdLimit: null,
      allowancePct: null,
      parked: false,
      parkedReason: null,
    },
    discovery: {
      stage: "mvp",
      stageLabel: "MVP",
      autopilot: { enabled: false, halted: false, haltReason: null, remainingBlockers: 0 },
      batchId: null,
      recommendedOpen: 0,
      mustAskOpen: 0,
    },
    ...overrides,
  };
}

describe("contextFillIn", () => {
  it("takes the fill of the latest context.updated and ignores other events", () => {
    const fill = contextFillIn([
      envelope(1, { t: "context.updated", at: 1, fill: 0.2, items: [] }),
      envelope(2, { t: "worker.status", at: 2, id: "w1", status: "working" }),
      envelope(3, { t: "context.updated", at: 3, fill: 0.45, items: [] }),
    ]);
    expect(fill).toBe(0.45);
  });

  it("returns null when no context.updated is in the page, and clamps out-of-range fills", () => {
    expect(
      contextFillIn([envelope(1, { t: "worker.status", at: 1, id: "w1", status: "idle" })]),
    ).toBeNull();
    expect(
      contextFillIn([envelope(2, { t: "context.updated", at: 2, fill: 1.7, items: [] })]),
    ).toBe(1);
  });
});

describe("readContextFill fallback", () => {
  it("falls back to the newest page of the log when the daemon has no context.fill, and reads one page only", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const client = {
      call: async (method: string, params: Record<string, unknown> = {}) => {
        if (method === "context.fill") throw new Error("method not found: context.fill");
        expect(method).toBe("swarm.events.since");
        calls.push(params);
        if (params.limit === 1)
          return { projectId: "p1", events: [], nextAfterSeq: 0, latestSeq: 1200, hasMore: false, skipped: [] };
        if (params.afterSeq === 700)
          return {
            projectId: "p1",
            events: [envelope(1100, { t: "context.updated", at: 1100, fill: 0.6, items: [] })],
            nextAfterSeq: 1200,
            latestSeq: 1200,
            hasMore: true,
            skipped: [],
          };
        throw new Error(`unexpected page ${String(params.afterSeq)}`);
      },
    };

    const fill = await readContextFill(client as unknown as Parameters<typeof readContextFill>[0], "p1");

    expect(fill).toBe(0.6);
    expect(calls).toEqual([
      { projectId: "p1", afterSeq: 0, limit: 1 },
      { projectId: "p1", afterSeq: 700, limit: SWARM_PAGE_LIMIT },
    ]);
  });
});

describe("readDiscoveryQaEntries", () => {
  it("keeps rows with a criterion id and fills the missing fields with safe defaults", () => {
    const rows = readDiscoveryQaEntries({
      entries: [
        {
          criterionId: "auth",
          question: "Who signs in?",
          answer: "Email",
          status: "settled",
          basis: "explicit",
          recommended: true,
          chosenForYou: false,
          mustAsk: true,
        },
        { question: "no id, dropped" },
        { criterionId: "theme", answer: "dark", basis: 7 },
      ],
    });
    expect(rows).toEqual([
      {
        criterionId: "auth",
        question: "Who signs in?",
        answer: "Email",
        status: "settled",
        basis: "explicit",
        recommended: true,
        chosenForYou: false,
        mustAsk: true,
      },
      {
        criterionId: "theme",
        question: "",
        answer: "dark",
        status: "",
        basis: null,
        recommended: false,
        chosenForYou: false,
        mustAsk: false,
      },
    ]);
  });

  it("returns null when the reply has no entry list", () => {
    expect(readDiscoveryQaEntries({})).toBeNull();
    expect(readDiscoveryQaEntries(null)).toBeNull();
  });
});

describe("EF Context panel view", () => {
  it("shows the fill as a percentage, or says it is not reported yet", () => {
    expect(fillPercent(0.456)).toBe(46);
    expect(fillPercent(null)).toBeNull();
    expect(fillLine(0.5)).toBe("Context 50% full");
    expect(fillLine(null)).toBe("Context: not reported yet");
  });

  it("shows the stage and the phase, and the cost the team chip shows", () => {
    expect(stageAndPhaseLine(status())).toBe("MVP · Planning");
    expect(stageAndPhaseLine(status({ discovery: null, phase: null }))).toBe("Stage not set");
    expect(costLine(status())).toBe("$0.02");
    // The team chip shows the same budget text once a limit is set, so the section and the chip agree on the spend.
    const limited = status({
      budget: {
        usdSpent: 0.02,
        usdLimit: 10,
        allowancePct: null,
        parked: false,
        parkedReason: null,
      },
    });
    expect(pillView(limited, {}).label).toContain(costLine(limited));
    expect(costLine(limited)).toBe("$0.02 of $10.00");
  });

  it("marks recommended, chosen-for-you and must-ask questions, and shows open ones as waiting", () => {
    const entries: DiscoveryQaEntry[] = [
      {
        criterionId: "auth",
        question: "Who signs in?",
        answer: "Email",
        status: "settled",
        basis: "explicit",
        recommended: true,
        chosenForYou: false,
        mustAsk: true,
      },
      {
        criterionId: "theme",
        question: "Which theme?",
        answer: "dark",
        status: "settled",
        basis: "defaulted",
        recommended: false,
        chosenForYou: true,
        mustAsk: false,
      },
      {
        criterionId: "tax",
        question: "",
        answer: "",
        status: "asked",
        basis: null,
        recommended: false,
        chosenForYou: false,
        mustAsk: false,
      },
    ];
    const rows = questionRows(entries);
    expect(rows[0]).toMatchObject({
      question: "Who signs in?",
      answer: "Email",
      waiting: false,
      marks: ["Recommended", "Must-ask"],
    });
    expect(rows[1]).toMatchObject({ answer: "dark", marks: ["Chosen for you"] });
    expect(rows[2]).toMatchObject({
      question: "tax",
      answer: "Waiting for an answer",
      waiting: true,
      marks: [],
    });
  });

  it("refuses an empty or over-long answer before it is sent", () => {
    expect(answerDraft("   ")).toEqual({ ok: false, reason: "Type the answer first." });
    expect(answerDraft("x".repeat(4_001)).ok).toBe(false);
    expect(answerDraft("  Email  ")).toEqual({ ok: true, freeText: "Email" });
  });
});
