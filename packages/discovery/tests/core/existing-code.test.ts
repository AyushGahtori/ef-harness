import { describe, expect, it, vi } from "vitest";
import {
  EXISTING_CODE_QUESTION,
  existingCodeQuestion,
  parseExistingCodeAnswer,
  settleExistingCodeAnswer,
  TOO_BROAD_LINE,
  type ExistingCodeState,
} from "../../src/core/existing-code.js";

const FOLDER = "C:/work/notes";
const fresh = (entries: readonly string[] | null): ExistingCodeState => ({ asked: false, choice: null, entries });

function ports(scan?: (path: string) => Promise<string | null>) {
  return {
    scan: scan === undefined ? undefined : vi.fn(scan),
    recordChoice: vi.fn(),
    saveSummary: vi.fn(),
  };
}

describe("existing code question (E6)", () => {
  it("a crowded folder asks the question once", () => {
    const first = existingCodeQuestion({ text: "a todo app", folder: FOLDER, state: fresh(["index.html"]) });
    expect(first).toContain(EXISTING_CODE_QUESTION);
    expect(first).toContain("Start fresh (Recommended)");
    expect(first).toContain("Read my existing code");
    const later = existingCodeQuestion({
      text: "make it blue",
      folder: FOLDER,
      state: { asked: true, choice: null, entries: ["index.html"] },
    });
    expect(later).toBeNull();
  });

  it("an empty folder does not ask", () => {
    expect(existingCodeQuestion({ text: "a todo app", folder: FOLDER, state: fresh([]) })).toBeNull();
    expect(existingCodeQuestion({ text: "a todo app", folder: FOLDER, state: fresh(null) })).toBeNull();
  });

  it("a brief about existing code asks even in an empty folder, with the folder pre-filled", () => {
    const line = existingCodeQuestion({ text: "add login to my existing app", folder: FOLDER, state: fresh([]) });
    expect(line).not.toBeNull();
    expect(line).toContain(`Read only this folder: ${FOLDER}`);
  });

  it("a settled choice is never asked again", () => {
    const line = existingCodeQuestion({
      text: "read the files in my repo",
      folder: FOLDER,
      state: { asked: false, choice: { kind: "start_fresh" }, entries: ["a.txt"] },
    });
    expect(line).toBeNull();
  });
});

describe("parsing the owner's answer", () => {
  it("reads start fresh, read my existing code, and read only this folder with a path", () => {
    expect(parseExistingCodeAnswer("Start fresh", FOLDER)).toEqual({ kind: "start_fresh" });
    expect(parseExistingCodeAnswer("Read my existing code", FOLDER)).toEqual({ kind: "read_existing", path: FOLDER });
    expect(parseExistingCodeAnswer("read only this folder: D:/other/app", FOLDER)).toEqual({
      kind: "read_folder",
      path: "D:/other/app",
    });
    expect(parseExistingCodeAnswer("read only this folder", FOLDER)).toEqual({ kind: "read_folder", path: FOLDER });
    expect(parseExistingCodeAnswer("let us build a store", FOLDER)).toBeNull();
  });
});

describe("settling the answer (E6)", () => {
  it("start fresh records the choice and never scans", async () => {
    const p = ports(async () => ({ kind: "none", text: "should not run" }));
    const result = await settleExistingCodeAnswer(
      { text: "Start fresh", folder: FOLDER, state: { asked: true, choice: null, entries: ["a.txt"] } },
      p,
    );
    expect(p.scan).not.toHaveBeenCalled();
    expect(p.recordChoice).toHaveBeenCalledWith({ kind: "start_fresh" });
    expect(result.line).toContain("Starting fresh");
  });

  it("read my existing code scans exactly once with the chosen path and saves the summary", async () => {
    const p = ports(async () => ({ kind: "summary", text: "Vite app, 12 files" }));
    const result = await settleExistingCodeAnswer(
      { text: "Read my existing code", folder: FOLDER, state: { asked: true, choice: null, entries: ["a.txt"] } },
      p,
    );
    expect(p.scan).toHaveBeenCalledTimes(1);
    expect(p.scan).toHaveBeenCalledWith(FOLDER);
    expect(p.saveSummary).toHaveBeenCalledWith("Vite app, 12 files");
    expect(result.line).toContain("Vite app, 12 files");
  });

  it("read only this folder scans that path, once", async () => {
    const p = ports(async () => ({ kind: "summary", text: "one repo" }));
    await settleExistingCodeAnswer(
      { text: "read only this folder: D:/other/app", folder: FOLDER, state: { asked: true, choice: null, entries: [] } },
      p,
    );
    expect(p.scan).toHaveBeenCalledTimes(1);
    expect(p.scan).toHaveBeenCalledWith("D:/other/app");
  });

  it("with no scan available, reading says so and does not throw", async () => {
    const p = ports();
    const result = await settleExistingCodeAnswer(
      { text: "Read my existing code", folder: FOLDER, state: { asked: true, choice: null, entries: ["a.txt"] } },
      p,
    );
    expect(result.line).toContain("not available in this build");
    expect(p.recordChoice).toHaveBeenCalledWith({ kind: "read_existing", path: FOLDER });
  });

  it("a failing scan is reported and does not throw", async () => {
    const p = ports(async () => {
      throw new Error("permission denied");
    });
    const result = await settleExistingCodeAnswer(
      { text: "Read my existing code", folder: FOLDER, state: { asked: true, choice: null, entries: ["a.txt"] } },
      p,
    );
    expect(result.line).toContain("permission denied");
    expect(p.saveSummary).not.toHaveBeenCalled();
  });

  it("continue and retry do not count as start fresh", async () => {
    const p = ports(async () => ({ kind: "none", text: "x" }));
    const state = { asked: true, choice: null, entries: ["a.txt"] } as const;
    const result = await settleExistingCodeAnswer({ text: "continue", folder: FOLDER, state }, p);
    expect(result).toEqual({ line: null, choice: null });
    expect(p.recordChoice).not.toHaveBeenCalled();
    const retry = await settleExistingCodeAnswer(
      { text: "Retry from where it stopped", folder: FOLDER, state },
      p,
    );
    expect(retry).toEqual({ line: null, choice: null });
    expect(p.recordChoice).not.toHaveBeenCalled();
  });

  it("an unclear reply settles as start fresh and never scans", async () => {
    const p = ports(async () => ({ kind: "none", text: "x" }));
    const result = await settleExistingCodeAnswer(
      { text: "let us build a store", folder: FOLDER, state: { asked: true, choice: null, entries: ["a.txt"] } },
      p,
    );
    expect(p.scan).not.toHaveBeenCalled();
    expect(p.recordChoice).toHaveBeenCalledWith({ kind: "start_fresh" });
    expect(result.line).toContain("didn't catch a choice");
  });

  it("does nothing when no question is pending", async () => {
    const p = ports(async () => ({ kind: "none", text: "x" }));
    const result = await settleExistingCodeAnswer(
      { text: "Read my existing code", folder: FOLDER, state: fresh(["a.txt"]) },
      p,
    );
    expect(result).toEqual({ line: null, choice: null });
    expect(p.scan).not.toHaveBeenCalled();
    expect(p.recordChoice).not.toHaveBeenCalled();
  });
});

describe("a folder that is too broad keeps the question open (E7)", () => {
  it("too_broad records nothing, and the question stays open for a project folder answer", async () => {
    const scan = vi
      .fn()
      .mockResolvedValueOnce({ kind: "too_broad" })
      .mockResolvedValueOnce({ kind: "summary", text: "Node app, 40 files" });
    const p = { scan, recordChoice: vi.fn(), saveSummary: vi.fn() };
    const first = await settleExistingCodeAnswer(
      { text: "Read my existing code", folder: "C:/", state: { asked: true, choice: null, entries: ["a.txt"] } },
      p,
    );
    expect(first).toEqual({ line: TOO_BROAD_LINE, choice: null });
    expect(p.recordChoice).not.toHaveBeenCalled();
    expect(p.saveSummary).not.toHaveBeenCalled();

    const second = await settleExistingCodeAnswer(
      { text: "read only this folder: D:/app", folder: "C:/", state: { asked: true, choice: null, entries: ["a.txt"] } },
      p,
    );
    expect(scan).toHaveBeenCalledTimes(2);
    expect(scan).toHaveBeenLastCalledWith("D:/app");
    expect(p.recordChoice).toHaveBeenCalledWith({ kind: "read_folder", path: "D:/app" });
    expect(second.line).toContain("Node app, 40 files");
  });

  it("a read that finds nothing is recorded and says why", async () => {
    const p = ports(async () => ({ kind: "none", text: "That folder is already an EF project." }));
    const result = await settleExistingCodeAnswer(
      { text: "Read my existing code", folder: FOLDER, state: { asked: true, choice: null, entries: ["a.txt"] } },
      p,
    );
    expect(p.recordChoice).toHaveBeenCalledWith({ kind: "read_existing", path: FOLDER });
    expect(p.saveSummary).not.toHaveBeenCalled();
    expect(result.line).toBe("That folder is already an EF project.");
  });
});
