import { describe, expect, it, vi } from "vitest";
import { settleExistingCodeAnswer, TOO_BROAD_LINE, type ExistingCodeState } from "@ef-harness/discovery";
import type { WorkspaceScanResult } from "../../src/bootstrap/workspace-scan.js";
import {
  existingCodeResearchFacts,
  scanExistingCodeFolder,
  summarizeWorkspaceScan,
} from "../../src/discovery/discovery-existing-code.js";

const CHOSEN = "C:/work/notes";
const asked: ExistingCodeState = { asked: true, choice: null, entries: ["old.txt"] };

function scanResult(partial: Partial<WorkspaceScanResult>): WorkspaceScanResult {
  return { path: CHOSEN, projectId: "p-1", scanned: true, ...partial };
}

describe("the scan port for read my existing code (E7)", () => {
  it("calls the scan exactly once with the chosen path and maps the result to a summary", async () => {
    const run = vi.fn(async () => scanResult({ recorded: false, fileCount: 12, frameworks: ["react"], truncated: true }));
    const outcome = await scanExistingCodeFolder({ scanPath: CHOSEN, run });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(CHOSEN);
    expect(outcome.kind).toBe("summary");
    if (outcome.kind !== "summary") return;
    expect(outcome.text).toContain("stack react");
    expect(outcome.text).toContain("12 files");
    expect(outcome.text).toContain("partial");
    expect(outcome.text).toContain("nothing recorded");
  });

  it("a folder that is too broad maps to too_broad, and the owner's question stays open", async () => {
    const run = vi.fn(async () => scanResult({ scanned: false, reason: "too_broad" }));
    const ports = { scan: (p: string) => scanExistingCodeFolder({ scanPath: p, run }), recordChoice: vi.fn(), saveSummary: vi.fn() };
    const result = await settleExistingCodeAnswer({ text: "Read my existing code", folder: "C:/", state: asked }, ports);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("C:/");
    expect(result).toEqual({ line: TOO_BROAD_LINE, choice: null });
    expect(ports.recordChoice).not.toHaveBeenCalled();
    expect(ports.saveSummary).not.toHaveBeenCalled();
  });

  it("an already-initialised folder says there is nothing new to read", () => {
    const outcome = summarizeWorkspaceScan(scanResult({ scanned: false, reason: "already_initialized_or_not_a_repo" }));
    expect(outcome.kind).toBe("none");
    if (outcome.kind === "none") expect(outcome.text).toContain("nothing new to read");
  });

  it("a recorded read of the project's own folder says so", () => {
    const outcome = summarizeWorkspaceScan(scanResult({ recorded: true, fileCount: 3, frameworks: [] }));
    expect(outcome).toEqual({ kind: "summary", text: "stack not detected; 3 files; recorded in this project" });
  });
});

describe("the architecture research fact (E7)", () => {
  it("is an Existing code fact when a summary is set, and nothing when it is not", () => {
    expect(existingCodeResearchFacts("stack react; 12 files")).toEqual([
      { id: "existing-code", title: "Existing code", text: "stack react; 12 files" },
    ]);
    expect(existingCodeResearchFacts(null)).toEqual([]);
    expect(existingCodeResearchFacts("   ")).toEqual([]);
  });
});
