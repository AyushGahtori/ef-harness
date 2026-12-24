// covers: the finished app's code review is told the answer shape EF accepts, with lines it can point at
import { parseFinalProjectAuditorV1, ShardedFinalProjectAuditor } from "@ef-harness/integrator";
import { expect, it } from "vitest";
import { brokenAddress, serverSaid } from "../../src/execution/audit-repair.js";
import { smallProblemsNote } from "../../src/execution/build-coordinator-loop.js";
import { FINAL_AUDIT_REVIEW_TEXT } from "../../src/prompts/final-audit.js";

it("shows an answer that EF's own reader accepts", () => {
  const start = FINAL_AUDIT_REVIEW_TEXT.indexOf("\n{") + 1;
  const example = JSON.parse(FINAL_AUDIT_REVIEW_TEXT.slice(start, FINAL_AUDIT_REVIEW_TEXT.indexOf("\n}", start) + 2)) as object;
  expect(parseFinalProjectAuditorV1(example)).toMatchObject({ verdict: "incomplete", weak_checks: [] });
  expect(parseFinalProjectAuditorV1({ missing: [], stubbed: [], unhandled_edge_cases: [], weak_checks: [], verdict: "complete" })).toMatchObject({ verdict: "complete" });
  expect(parseFinalProjectAuditorV1({ blocked: true, reason: "no files" })).toMatchObject({ blocked: true });
});

it("numbers the lines of every file", () => {
  const shard = { id: "feature:F-a", kind: "feature" as const, subjectId: "F-a", requirements: [{ id: "R1", text: "saves" }], files: [{ path: "src/a.ts", content: "one\ntwo" }], diff: "" };
  expect(new ShardedFinalProjectAuditor().promptFor(shard, "").prompt).toContain("FILE src/a.ts\n1: one\n2: two");
});

it("knows the same broken address on every page and size", () => {
  expect(brokenAddress("/ @ 375px HTTP 500 http://127.0.0.1:3000/api/tasks")).toBe("/api/tasks");
  expect(brokenAddress('it never appeared. Server error HTTP 502 on http://127.0.0.1:3001/api/tasks?x=1')).toBe("/api/tasks");
  expect(brokenAddress("the answer was 404")).toBeNull();
});

it("gives a repair what the server printed, or says that the error is hidden", () => {
  expect(serverSaid("Error: no such table: tasks\n  at list (src/tasks.ts:3)")).toContain("no such table: tasks");
  expect(serverSaid("VITE ready in 164 ms")).toContain("hides it");
});

it("tells the person about small problems, and says nothing when there are none", () => {
  expect(smallProblemsNote([])).toBe("");
  expect(smallProblemsNote(["The error text vanishes.", "x".repeat(400)])).toMatch(/not fixed: 1\) The error text vanishes\. 2\) x{237}\.\.\. Tell me/);
});
