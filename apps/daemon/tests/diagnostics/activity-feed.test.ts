import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describeActivity, type ActivityItem } from "@ef-harness/shared-contracts";
import { afterEach, describe, expect, it } from "vitest";
import { ActivityFeed } from "../../src/diagnostics/activity-feed.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function feed(keep?: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-activity-"));
  dirs.push(dir);
  const file = path.join(dir, "activity.jsonl");
  const published: ActivityItem[] = [];
  const open = () =>
    new ActivityFeed({ fileFor: () => file, publish: (_id, item) => published.push(item), now: () => 1_000, ...(keep ? { keep } : {}) });
  return { file, published, open };
}

describe("activity history", () => {
  it("says what happened in plain words and keeps it after a restart", () => {
    const { published, open } = feed();
    const first = open();
    first.record("p1", "build.task_started", { taskId: "t1", attemptNumber: 2 });
    first.record("p1", "build.check_executed", { taskId: "t1", checkId: "c1", status: "failed", failure: "2 tests failed" });
    first.record("p1", "board.snapshot", { tasks: [] });
    expect(published.map((item) => item.text)).toEqual(["Task t1 started (attempt 2).", "Task t1: check c1 failed."]);

    const after = open().since("p1");
    expect(after.latest).toBe(2);
    expect(after.items).toMatchObject([
      { id: 1, stage: "coding", kind: "task", status: "started", taskId: "t1", attempt: 2 },
      { id: 2, stage: "checking", kind: "check", status: "failed", reason: "2 tests failed" },
    ]);
    expect(open().since("p1", 1).items.map((item) => item.id)).toEqual([2]);
  });

  it("shows the reply and the verdict as two separate lines", () => {
    const { published, open } = feed();
    const subject = open();
    subject.record("p1", "model.thinking.completed", { stage: "architecture", label: "Architecture", status: "completed", elapsedMs: 18_000 });
    subject.record("p1", "model.answer.checked", { stage: "architecture", label: "Architecture", accepted: false, problemCount: 20, firstProblems: ["skeleton.ok is not allowed"] });
    subject.record("p1", "model.answer.checked", { stage: "architecture", label: "Architecture", accepted: true, problemCount: 0, firstProblems: [] });
    expect(published.map((item) => [item.status, item.text])).toEqual([
      ["done", "The model replied in 18s (Architecture)."],
      ["rejected", "The answer was rejected: 20 problems (Architecture). Asking again."],
      ["done", "The answer was accepted (Architecture)."],
    ]);
    expect(published[1]?.reason).toBe("skeleton.ok is not allowed");
  });

  it("never stores a key or a token", () => {
    const { file, open } = feed();
    open().record("p1", "build.task_failed", { taskId: "t1", reason: `bad key ${["sk-", "abcdefgh12345678"].join("")} and Bearer abc.def` });
    const stored = fs.readFileSync(file, "utf8");
    expect(stored).not.toContain("abcdefgh12345678");
    expect(stored).not.toContain("abc.def");
  });

  it("skips heartbeats and repeats, and keeps only the newest lines", () => {
    const { file, published, open } = feed(8);
    const subject = open();
    subject.record("p1", "pipeline.stage", { stage: "research", status: "running" });
    subject.record("p1", "pipeline.activity", { stage: "research", text: "Reading docs" });
    subject.record("p1", "pipeline.activity", { stage: "research", text: "Reading docs" });
    expect(published).toHaveLength(1);
    for (let index = 0; index < 30; index += 1) subject.record("p1", "pipeline.activity", { text: `line ${String(index)}` });
    expect(subject.since("p1").items).toHaveLength(8);
    expect(fs.readFileSync(file, "utf8").trim().split("\n").length).toBeLessThanOrEqual(10);
    expect(open().since("p1").items.at(-1)?.text).toBe("line 29");
  });

  it("keeps going when the history cannot be written", () => {
    const { published, file, open } = feed();
    fs.mkdirSync(file);
    expect(() => open().record("p1", "build.completed", {})).not.toThrow();
    expect(published).toHaveLength(1);
  });

  it("has a sentence for every event the backend sends", () => {
    const root = fileURLToPath(new URL("../../src", import.meta.url));
    const names = new Set<string>();
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".ts")) {
          const source = fs.readFileSync(full, "utf8");
          for (const match of source.matchAll(/(?:type: |emit\()"((?:pipeline|planning|build|sweep|brownfield|recovery|combination|steering|preview|discovery)\.[a-z0-9_.]+)"/g)) {
            names.add(match[1] ?? "");
          }
        }
      }
    };
    walk(root);
    expect(names.size).toBeGreaterThan(40);
    const unnamed = [...names].filter((name) => describeActivity(name, {})?.hidden === true);
    expect(unnamed).toEqual([]);
  });
});
