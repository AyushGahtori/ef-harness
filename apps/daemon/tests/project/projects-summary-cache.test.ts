// covers: AREA-RPC — projects.summary reuses a per-project cache and does not open a closed project
import { describe, expect, it } from "vitest";
import type { ProjectRecord } from "@ef-harness/db";
import {
  PROJECT_SUMMARY_TTL_MS,
  summarizeProjects,
  type OpenProjectFacts,
  type ProjectSummaryCache,
} from "../../src/project/projects-summary.js";

function record(id: string, name: string): ProjectRecord {
  return {
    id,
    path: `C:/work/${id}`,
    displayName: name,
    schemaVersion: 1,
    status: "ok",
    lastOpenedAt: 10,
    lastSeenAt: 10,
  };
}

function facts(phase: string): OpenProjectFacts {
  return {
    title: "Live",
    workers: 2,
    building: true,
    spentMicroUsd: 40,
    stateDb: {
      writer: {
        get(sql: string) {
          reads += 1;
          if (sql.includes("pipeline_phase")) return { value: phase };
          if (sql.includes("active_question_card")) return { value: null };
          return { at: 50 };
        },
      },
    },
  };
}

let reads = 0;
let opens: string[] = [];

function cache(now: number, openIds: ReadonlySet<string>): ProjectSummaryCache {
  return {
    now,
    ttlMs: PROJECT_SUMMARY_TTL_MS,
    entries: new Map(),
    invalidated: new Set(),
    isOpen: (projectId) => openIds.has(projectId),
  };
}

describe("projects.summary cache", () => {
  it("does not open project databases again inside the TTL", () => {
    reads = 0;
    opens = [];
    const held = cache(1_000, new Set(["a", "b"]));
    const input = {
      records: [record("a", "A"), record("b", "B")],
      profileDir: "C:/profile",
      foregroundProjectId: "a",
      cache: held,
      open(projectId: string) {
        opens.push(projectId);
        return facts("planning");
      },
    };
    summarizeProjects(input);
    const afterFirst = reads;
    expect(opens).toEqual(["a", "b"]);
    expect(afterFirst).toBeGreaterThan(0);
    opens = [];
    summarizeProjects({ ...input, cache: { ...held, now: 1_000 + PROJECT_SUMMARY_TTL_MS - 1 } });
    expect(opens).toEqual([]);
    expect(reads).toBe(afterFirst);
  });

  it("uses the registry row and the cache for a closed project and does not call open", () => {
    reads = 0;
    opens = [];
    const held = cache(5_000, new Set(["open-one"]));
    held.entries.set("closed-one", {
      at: 1,
      row: {
        projectId: "closed-one",
        title: "Cached",
        workspaceDir: "C:/work/closed-one",
        status: "ok",
        phase: "planning",
        open: true,
        foreground: false,
        building: true,
        workers: 4,
        needsYou: 1,
        needsYouReasons: ["plan_ready"],
        spentMicroUsd: 90,
        lastActivityAt: 77,
      },
    });
    const rows = summarizeProjects({
      records: [record("closed-one", "From registry"), record("open-one", "Open")],
      profileDir: "C:/profile",
      foregroundProjectId: null,
      cache: held,
      open(projectId: string) {
        opens.push(projectId);
        if (projectId === "closed-one") throw new Error("closed project must not be opened");
        return facts("discovering");
      },
    });
    const closed = rows.find((row) => row.projectId === "closed-one");
    expect(opens).toEqual(["open-one"]);
    expect(closed).toMatchObject({
      title: "From registry",
      workspaceDir: "C:/work/closed-one",
      phase: "planning",
      open: false,
      workers: 0,
      building: false,
      needsYou: 1,
      spentMicroUsd: 90,
    });
  });
});

describe("projects.summary for a folder that is gone", () => {
  it("says so on each read, cached row or not", () => {
    const held = cache(1_000, new Set(["a"]));
    const input = { records: [record("a", "Gone"), { ...record("b", "Here"), path: process.cwd() }], foregroundProjectId: null, profileDir: process.cwd(), open: () => facts("discovering"), cache: held };
    summarizeProjects(input);
    const rows = summarizeProjects(input);
    expect(rows.find((row) => row.projectId === "a")?.folderMissing).toBe(true);
    expect(rows.find((row) => row.projectId === "b")?.folderMissing).toBeUndefined();
  });
});
