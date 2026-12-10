// BUG-030: chats in one folder share one project, but each chat thread reads only its own discovery turns.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DiscoveryDbRepo, LocalSqliteKnowledgeGraph } from "@ef-harness/discovery";
import { canonicalAssetAbsolute } from "@ef-harness/shared-contracts";
import type { DiscoveryController } from "../../src/discovery/discovery-controller.js";
import { runOpeningStep } from "../../src/discovery/discovery-controller-batch-flow.js";
import type { ActiveProjectRuntime } from "../../src/project/project-runtime.js";

type ReviewedTurn = { readonly id: string; readonly author: string; readonly text: string };

let dir: string;
let repo: DiscoveryDbRepo;
let clock: number;

function insertTurn(id: string, text: string, threadId: string | null): void {
  clock += 1;
  repo.insertTurn({ id, author: "developer", target: null, text, createdAt: clock, threadId });
}

/**
 * Runs the opening-review step with a stub model that records the transcript it was given and then fails, so the step
 * returns without touching any other state. The recorded turns are what the model would have read.
 */
async function openingReviewTurnsFor(threadId: string | null): Promise<readonly ReviewedTurn[]> {
  const seen: ReviewedTurn[][] = [];
  const orchestrator = {
    async runOpeningReview(input: { readonly turns: ReviewedTurn[] }) {
      seen.push([...input.turns]);
      throw new Error("stub model: the test reads what was sent, nothing more");
    },
  };
  const runtime = {
    projectId: "project-1",
    workItemId: "work-1",
    discovery: { repo },
  } as unknown as ActiveProjectRuntime;
  await runOpeningStep(
    {} as DiscoveryController,
    runtime,
    orchestrator as never,
    {} as never,
    { depthCatalog: [] } as never,
    "latest message",
    "turn-0099",
    threadId,
  );
  expect(seen).toHaveLength(1);
  return seen[0] ?? [];
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-thread-iso-"));
  repo = new DiscoveryDbRepo(new LocalSqliteKnowledgeGraph(path.join(dir, "state.db")));
  clock = 0;
  insertTurn("turn-0001", "Read docs/handoff/11-tests-finish-parallel.md and run the lanes", "thread-1");
  insertTurn("turn-0002", "A legacy prompt written before thread ids", null);
  insertTurn("turn-0003", "Build a habit tracker for my team", "thread-2");
});

afterEach(() => {
  repo.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("discovery turn isolation by chat thread (BUG-030)", () => {
  it("the opening review for thread 2 is given only thread 2's turns", async () => {
    const turns = await openingReviewTurnsFor("thread-2");
    expect(turns.map((turn) => turn.id)).toEqual(["turn-0003"]);
    expect(turns[0]?.text).toBe("Build a habit tracker for my team");
  });

  it("the opening review for thread 1 never sees thread 2's prompt", async () => {
    const turns = await openingReviewTurnsFor("thread-1");
    expect(turns.map((turn) => turn.id)).toEqual(["turn-0001"]);
  });

  it("a thread never sees legacy rows, and a call with no thread sees only legacy rows", async () => {
    expect((await openingReviewTurnsFor("thread-2")).some((turn) => turn.id === "turn-0002")).toBe(false);
    expect((await openingReviewTurnsFor(null)).map((turn) => turn.id)).toEqual(["turn-0002"]);
  });

  it("an unscoped read still returns every turn, so counters and the pipeline are unchanged", () => {
    expect(repo.listTurns().map((turn) => turn.id)).toEqual(["turn-0001", "turn-0002", "turn-0003"]);
    expect(repo.countTurns()).toBe(3);
  });

  it("turn ids stay unique across threads, so a new thread continues the numbering", () => {
    expect(() => insertTurn("turn-0001", "a second thread restarting at 1", "thread-3")).toThrow(/UNIQUE|PRIMARY/);
    expect(repo.countTurns() + 1).toBe(4);
  });

  it("the first threaded message claims the legacy turns once; a later chat claims nothing", () => {
    // A project whose only rows are legacy: nothing is threaded yet, so the first thread claims both.
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "ef-thread-claim-"));
    const freshRepo = new DiscoveryDbRepo(new LocalSqliteKnowledgeGraph(path.join(fresh, "state.db")));
    try {
      freshRepo.insertTurn({ id: "turn-0001", author: "developer", target: null, text: "the chat in progress", createdAt: 1, threadId: null });
      freshRepo.insertTurn({ id: "turn-0002", author: "developer", target: null, text: "another legacy row", createdAt: 2, threadId: null });

      expect(freshRepo.claimLegacyTurns("thread-A")).toBe(2);
      expect(freshRepo.listTurns({ threadId: "thread-A" }).map((turn) => turn.id)).toEqual(["turn-0001", "turn-0002"]);
      // Idempotent: the same thread asking again, or a second thread, changes nothing.
      expect(freshRepo.claimLegacyTurns("thread-A")).toBe(0);
      expect(freshRepo.claimLegacyTurns("thread-B")).toBe(0);
      expect(freshRepo.listTurns({ threadId: "thread-B" })).toEqual([]);
    } finally {
      freshRepo.close();
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  });

  it("a project that already has a threaded row leaves its legacy rows alone", () => {
    // The shared beforeEach state: thread-1 and thread-2 have rows, and turn-0002 is legacy.
    expect(repo.claimLegacyTurns("thread-3")).toBe(0);
    expect(repo.listTurns({ threadId: null }).map((turn) => turn.id)).toEqual(["turn-0002"]);
    expect(repo.listTurns({ threadId: "thread-3" })).toEqual([]);
  });

  it("an old database without thread_id opens, keeps its turns as legacy, and a new thread does not see them", () => {
    const oldDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-thread-old-"));
    const oldPath = path.join(oldDir, "state.db");
    try {
      // The shape a state file had before the thread column: schema/state.sql with one legacy turn.
      const old = new DatabaseSync(oldPath);
      old.exec(fs.readFileSync(canonicalAssetAbsolute("stateSql"), "utf8"));
      old
        .prepare("INSERT INTO turns(id, author, target, text, created_at) VALUES ('turn-0001', 'developer', NULL, 'old prompt', 1)")
        .run();
      old.close();

      const upgraded = new DiscoveryDbRepo(new LocalSqliteKnowledgeGraph(oldPath));
      try {
        expect(upgraded.listTurns({ threadId: "thread-2" })).toEqual([]);
        expect(upgraded.listTurns({ threadId: null }).map((turn) => turn.id)).toEqual(["turn-0001"]);
        upgraded.insertTurn({ id: "turn-0002", author: "developer", target: null, text: "new", createdAt: 2, threadId: "thread-2" });
        expect(upgraded.listTurns({ threadId: "thread-2" }).map((turn) => turn.id)).toEqual(["turn-0002"]);
      } finally {
        upgraded.close();
      }
    } finally {
      fs.rmSync(oldDir, { recursive: true, force: true });
    }
  });
});
