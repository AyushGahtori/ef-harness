import { describe, expect, it } from "vitest";
import type { DiscoveryQaEntry } from "../src/rpc.js";
import { answerProgress, displayPath, explorerRows, fileKind, newFiles, sectionOf } from "../src/gui/context-tree.js";

const files = [
  ".ef-harness/plans/ARCHITECTURE.md",
  ".ef-harness/plans/PLAN.md",
  ".ef-harness/plans/features/F-Auth.json",
  ".ef-harness/plans/features/F-Deck.json",
  "features/F-Auth/journey.test.mjs",
  ".ef-harness/plans/tasks/001-login.md",
];
const open = { toggled: new Set<string>(), collapseByDefault: false, fresh: new Set<string>() };

describe("context file explorer", () => {
  it("strips the plans folder and sorts files into sections", () => {
    expect(displayPath(".ef-harness/plans/tasks/001-login.md")).toBe("tasks/001-login.md");
    expect(sectionOf("ARCHITECTURE.md")).toBe("architecture");
    expect(sectionOf("PLAN.md")).toBe("plan");
    expect(sectionOf("features/F-Auth.json")).toBe("features");
    expect(sectionOf("features/F-Auth/journey.test.mjs")).toBe("tests");
    expect(sectionOf(displayPath(".ef-harness/draft/tasks/F-Auth/t1.md"))).toBe("draft");
    expect(sectionOf("tasks/001-login.md")).toBe("tasks");
    expect(sectionOf("src/x.ts")).toBe("other");
  });

  it("lists sections in a fixed order with counts, folders inside, files last", () => {
    const rows = explorerRows({ files, ...open });
    expect(rows.filter((row) => row.kind === "section").map((row) => `${row.label}:${row.kind === "section" ? row.count : 0}`)).toEqual([
      "Plan:1",
      "Architecture:1",
      "Features:2",
      "Tasks:1",
      "Tests:1",
    ]);
    const labels = rows.map((row) => `${row.kind[0]}${String(row.depth)}${row.label}`);
    expect(labels).toContain("f1F-Auth");
    // The journey test sits in the Tests section, in a folder named after its feature.
    expect(labels).toContain("f1F-Auth");
    expect(labels).toContain("f2journey.test.mjs");
    expect(labels).toContain("f1F-Deck.json");
  });

  it("hides a closed section's rows and honours collapse-by-default", () => {
    const closed = explorerRows({ files, toggled: new Set(["s:features"]), collapseByDefault: false, fresh: new Set() });
    expect(closed.some((row) => row.kind === "file" && row.label === "F-Deck.json")).toBe(false);
    expect(closed.some((row) => row.kind === "file" && row.label === "journey.test.mjs")).toBe(true);
    const big = explorerRows({ files, toggled: new Set(), collapseByDefault: true, fresh: new Set() });
    expect(big.some((row) => row.kind === "folder" && row.label === "F-Auth" && !row.open)).toBe(true);
    expect(big.some((row) => row.label === "journey.test.mjs")).toBe(false);
    expect(big.filter((row) => row.kind === "section")).toHaveLength(5);
  });

  it("marks fresh files and never marks the first read", () => {
    const rows = explorerRows({ files, toggled: new Set(), collapseByDefault: false, fresh: new Set([".ef-harness/plans/PLAN.md"]) });
    expect(rows.find((row) => row.kind === "file" && row.label === "PLAN.md")).toMatchObject({ isNew: true });
    expect(newFiles(null, files)).toEqual([]);
    expect(newFiles(new Set(files.slice(0, 5)), files)).toEqual([files[5]]);
  });

  it("types files by name", () => {
    expect(fileKind("journey.test.mjs")).toBe("test");
    expect(fileKind("PLAN.md")).toBe("doc");
    expect(fileKind("F-Auth.json")).toBe("data");
    expect(fileKind("x.ts")).toBe("code");
  });
});

describe("answer progress", () => {
  const entry = (answer: string): DiscoveryQaEntry => ({ criterionId: "c", question: "q", answer, status: "x", basis: null, recommended: false, chosenForYou: false, mustAsk: false });
  it("counts answered questions", () => {
    expect(answerProgress([]).line).toBe("No questions yet");
    expect(answerProgress([entry("a"), entry("")]).line).toBe("1 of 2 answered");
    expect(answerProgress([entry("a")]).line).toBe("All 1 answered");
  });
});

describe("draft files", () => {
  it("show as a Draft section first, with their folders", () => {
    const rows = explorerRows({
      files: [".ef-harness/draft/spec/requirements.md", ".ef-harness/draft/tasks/F-Auth/login.md", ".ef-harness/plans/features/F-Auth.json"],
      toggled: new Set(),
      collapseByDefault: false,
      fresh: new Set(),
    });
    const sections = rows.filter((row) => row.kind === "section").map((row) => row.label);
    expect(sections).toEqual(["Draft", "Features"]);
    const labels = rows.map((row) => row.label);
    expect(labels).toContain("spec");
    expect(labels).toContain("tasks");
    expect(labels).toContain("login.md");
  });
});
