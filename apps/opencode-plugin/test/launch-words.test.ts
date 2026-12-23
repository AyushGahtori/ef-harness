// covers: launch package F — plain words: every reason code has a sentence, an untried app is not "ready", cost is a range
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HarnessdEvent } from "../src/server/harnessd/client.js";
import { estimateLine } from "../src/server/plan-flow.js";
import { milestoneFor } from "../src/server/progress.js";
import { readBuildSummary, readyText } from "../src/server/ready-land-flow.js";
import { REASON_TEXT } from "../src/server/reason-text.js";

const execution = path.resolve(import.meta.dirname, "../../daemon/src/execution");

/** Reason codes the build sends: literals in the build and coding files, and the reasons a coding stop can carry. */
function emittedCodes(): string[] {
  const codes = new Set<string>();
  for (const file of fs.readdirSync(execution).filter((name) => /^(build-|coding-).*\.ts$/.test(name))) {
    const text = fs.readFileSync(path.join(execution, file), "utf8");
    for (const match of text.matchAll(/\breason:\s*"([a-z]+(?:_[a-z]+)+)"/g)) codes.add(match[1]!);
    for (const set of text.matchAll(/const (?:TASK|CONNECTION)_REASONS = new Set\(\[([\s\S]*?)\]\)/g)) {
      for (const match of set[1]!.matchAll(/"([a-z_]+)"/g)) codes.add(match[1]!);
    }
  }
  return [...codes];
}

describe("plain words", () => {
  it("has a sentence for every reason code the build emits", () => {
    const codes = emittedCodes();
    expect(codes.length).toBeGreaterThan(15);
    expect(codes.filter((code) => REASON_TEXT[code] === undefined)).toEqual([]);
  });

  it("names a failed task by its title and says why", () => {
    const event = { seq: 1, type: "build.task_failed", payload: { taskId: "T-3", reason: "empty_candidate_diff" } } as unknown as HarnessdEvent;
    expect(milestoneFor(event, new Map([["T-3", "Add the save button"]]))?.text).toBe(
      "Task Add the save button failed. The model changed no files. Try again, or choose a stronger model.",
    );
  });

  it("does not call an app that was never installed ready or passed", () => {
    const summary = readBuildSummary({ status: "completed", acceptedTaskIds: ["T-1"], needsInstall: true, finalAudit: { ran: true } });
    expect(summary.notTried).toBe(true);
    const text = readyText(summary, "shop");
    expect(text).toContain("not installed or tried");
    expect(text).not.toContain("Final check: passed.");
    expect(readBuildSummary({ finalAudit: { ran: true, layerB: { skipped: true, reason: "non-UI project" } } }).notTried).toBe(false);
  });

  it("says which features were tested, failed and not tested", () => {
    const behaviour = {
      tested: [{ title: "Add a book" }],
      failed: [{ title: "Tick it off", detail: "step 2 of 3 (click text=Done): it never appeared" }],
      notTested: [{ title: "Export", reason: "no journey was planned for it" }],
    };
    const text = readyText(readBuildSummary({ status: "failed", behaviour, finalAudit: { ran: true } }), "shop");
    expect(text).toContain("1 tested and working, 1 failed, 1 not tested.");
    expect(text).toContain("Tick it off (step 2 of 3");
    expect(text).toContain("Export (no journey was planned for it)");
  });

  it("names what was not tried, and never says passed over it", () => {
    const behaviour = { tested: [{ title: "Add a book" }], failed: [], notTested: ["Export", "Search", "Sort", "Share", "Print"].map((title) => ({ title, reason: "no journey was planned for it" })) };
    const text = readyText(readBuildSummary({ status: "completed", behaviour, finalAudit: { ran: true } }), "shop");
    expect(text).not.toContain("Final check: passed.");
    expect(text).toContain("not tried: Export, Search, Sort, Share, Print");
    expect(text).toContain("also Share, Print");
    const event = { seq: 2, type: "build.completed", payload: { status: "completed", acceptedTaskIds: ["T-1"], failedTaskIds: [], behaviour } } as unknown as HarnessdEvent;
    expect(milestoneFor(event, new Map())?.text).toContain("Not tried: Export, Search, Sort, Share, Print.");
  });

  it("does not call an app ready when not one feature was used", () => {
    const behaviour = { tested: [], failed: [], notTested: [{ title: "Total an invoice", reason: "the project has nothing that can be started" }] };
    const summary = readBuildSummary({ status: "completed", behaviour, finalAudit: { ran: true } });
    expect(summary.notTried).toBe(true);
    expect(readyText(summary, "shop")).toContain("No feature of the app was used");
  });

  it("says why a build waits when its final check could not run", () => {
    const event = { seq: 3, type: "build.completed", payload: { status: "paused", finalCheckUnrun: true, message: "Build paused: the finished app could not be checked. Say /build to run the check again." } } as unknown as HarnessdEvent;
    expect(milestoneFor(event, new Map())?.text).toContain("Say /build to run the check again.");
  });

  it("shows the build cost as a range", () => {
    expect(estimateLine({ estimatedBuildCostUsd: 2, estimatedBuildCostLowUsd: 1.2, estimatedBuildCostHighUsd: 3, spentSoFarUsd: 0.5, projectCapUsd: 10 })).toBe(
      "Estimated build: $1.20 to $3.00 (spent $0.50 of $10.00 cap)",
    );
  });
});
