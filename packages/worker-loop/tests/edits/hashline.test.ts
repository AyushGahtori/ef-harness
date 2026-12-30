import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import {
  EditRecoveryTracker,
  EditToolDispatcher,
  MemoryReadObservationCache,
  StaleRangeHashError,
  hashAnchorOf,
  hashAnnotatedView,
  parseHashAnchor,
  recommendedEditFormatForModel,
  resolveHashRange,
} from "../../src/edits/index.js";

describe("V2 P1.4 hash-anchored range edits and model-adaptive edit routing", () => {
  it("formats, parses, and resolves hash anchors even across small line shifts", () => {
    const content = [
      "export function add(a: number, b: number) {",
      "  const sum = a + b;",
      "  return sum;",
      "}",
      "",
    ].join("\n");

    const startRef = hashAnchorOf(2, "  const sum = a + b;");
    const endRef = hashAnchorOf(3, "  return sum;");
    expect(parseHashAnchor(startRef)).toEqual({ lineNumber: 2, hash: startRef.split(":")[1] });
    expect(hashAnnotatedView(content, 1, 4)).toContain(`${startRef} |   const sum = a + b;`);

    const resolved = resolveHashRange(content, startRef, endRef, "src/math.ts");
    expect(resolved.startLine).toBe(2);
    expect(resolved.endLine).toBe(3);

    // Shift file down by 2 lines -> unique hash match within +/-3 lines still resolves accurately!
    const shifted = `// header 1\n// header 2\n${content}`;
    const resolvedShifted = resolveHashRange(shifted, startRef, endRef, "src/math.ts");
    expect(resolvedShifted.startLine).toBe(4);
    expect(resolvedShifted.endLine).toBe(5);
  });

  it("rejects stale hash anchors with a fresh hash-annotated view", () => {
    const content = "const a = 1;\nconst b = 2;\n";
    expect(() => resolveHashRange(content, "1:ffff", "2:ffff", "src/a.ts")).toThrow(StaleRangeHashError);
  });

  it("applies replaceHashRange cleanly after recovery unlock", () => {
    const root = tempDir("ef-hashline");
    const file = path.join(root, "src", "sum.ts");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const initial = "export function sum(a: number, b: number) {\n  return a - b;\n}\n";
    fs.writeFileSync(file, initial, "utf8");

    const recovery = new EditRecoveryTracker();
    // Unlock step 3 recovery for src/sum.ts
    for (let i = 0; i < 3; i += 1) {
      recovery.recordMatchFailure("att-1", "src/sum.ts", {
        startLine: 1,
        endLine: 3,
        snippet: initial,
        numberedView: initial,
        rangeHash: "x",
      });
    }
    const reader = new MemoryReadObservationCache();
    reader.note("att-1", "src/sum.ts", initial);
    const dispatcher = new EditToolDispatcher({
      worktreePath: root,
      writeScope: ["src/**"],
      attemptId: "att-1",
      modelProfile: { editFormat: "search_replace" },
      fileReader: reader,
      recovery,
    });
    const ref = hashAnchorOf(2, "  return a - b;");
    const res = dispatcher.replaceHashRange("src/sum.ts", ref, ref, "  return a + b;\n");
    expect(res.filesWritten).toEqual(["src/sum.ts"]);
    expect(fs.readFileSync(file, "utf8")).toContain("return a + b;");
  });

  it("routes edit formats by model family per 2026 empirical benchmarks", () => {
    expect(recommendedEditFormatForModel("deepseek-flash").primary).toBe("search_replace");
    expect(recommendedEditFormatForModel("qwen3-coder-480b").primary).toBe("search_replace");
    expect(recommendedEditFormatForModel("gpt-6-codex").primary).toBe("apply_patch");
    expect(recommendedEditFormatForModel("gpt-5.3-codex").primary).toBe("apply_patch");
    expect(recommendedEditFormatForModel("claude-sonnet-5.6").primary).toBe("str_replace");
    expect(recommendedEditFormatForModel("gemini-3.8-flash").primary).toBe("str_replace");
  });
});
