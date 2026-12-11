// covers: AREA-EXEC — atomic tool-pair compaction: keeps tool_use paired with tool_result across 200 fast-check histories
import { assert, integer, property } from "fast-check";
import { describe, expect, it } from "vitest";
import {
  WorkerContextBuilder,
  renderMustBand,
  toolPairViolations,
  type HistoryStep,
} from "../../src/context/index.js";
import { memory, packet, profile } from "./fixture.js";

describe("atomic tool-pair compaction", () => {
  it("keeps tool_use paired with tool_result across 200 fast-check histories", () => {
    const brief = packet();
    const mustText = renderMustBand(brief);
    const builder = new WorkerContextBuilder();
    assert(
      property(
        integer({ min: 0, max: 18 }),
        integer({ min: 0, max: 500 }),
        integer({ min: 0, max: 9_999 }),
        (stepCount, bodySize, salt) => {
          const history: HistoryStep[] = Array.from({ length: stepCount }, (_, index) => {
            const step = index + 1;
            const toolCount = step % 4;
            return {
              step,
              assistantText: `assistant ${step} ${salt}`,
              reasoning: [
                { kind: "reasoning" as const, opaque: `OPAQUE:${step}:0:${salt}` },
                { kind: "reasoning" as const, opaque: `OPAQUE:${step}:1:${salt}` },
              ],
              toolCalls: Array.from({ length: toolCount }, (_, toolIndex) => ({
                id: `tool-${step}-${toolIndex}`,
                name: toolIndex % 2 === 0 ? "read_file" : "str_replace",
                input: { path: `src/f${toolIndex}.ts` },
                resultSummary: `summary ${step}-${toolIndex} ART-${step}-${toolIndex}`,
                content: `${"y".repeat(bodySize)} body ${step}-${toolIndex}`,
                artifactIds: [`ART-${step}-${toolIndex}`],
              })),
            };
          });
          const result = builder.buildRequest({
            packet: brief,
            modelProfile: profile(24_000),
            workingMemory: memory({ learnedFacts: ["fact stays"] }),
            history,
            step: Math.max(1, stepCount + 1),
            turnSummarizer: () => ({ progress_note: "progress stays keyed to SI-212" }),
          });
          expect(result.status).not.toBe("task_too_large_for_model");
          if (result.status === "task_too_large_for_model") return;
          expect(toolPairViolations(result.messages)).toEqual([]);
          expect(result.zones[1].text).toBe(mustText);
          expect(result.zones[3].text).toContain("fact stays");
          const verbatim = new Set(result.verbatimStepNumbers);
          for (const message of result.messages) {
            if (message.role !== "assistant") continue;
            if (verbatim.has(message.step)) {
              const first = message.content.indexOf(`OPAQUE:${message.step}:0:${salt}`);
              const second = message.content.indexOf(`OPAQUE:${message.step}:1:${salt}`);
              expect(first).toBeGreaterThanOrEqual(0);
              expect(second).toBeGreaterThan(first);
              expect(message.reasoning.map((item) => item.opaque)).toEqual([
                `OPAQUE:${message.step}:0:${salt}`,
                `OPAQUE:${message.step}:1:${salt}`,
              ]);
            } else {
              expect(message.reasoning).toEqual([]);
              expect(message.content).not.toContain(`OPAQUE:${message.step}:`);
            }
          }
          for (const step of history) {
            if (verbatim.has(step.step)) continue;
            expect(result.text).not.toContain(`OPAQUE:${step.step}:0:${salt}`);
          }
        },
      ),
      { numRuns: 200, seed: 54 },
    );
  });
});

describe("cache-prefix property", () => {
  const builder = new WorkerContextBuilder();

  function build(historyLength: number, salt: number, contextWindow: number, workingNote: string) {
    const history: HistoryStep[] = Array.from({ length: historyLength }, (_, index) => {
      const step = index + 1;
      return {
        step,
        assistantText: `assistant ${step} ${salt}`,
        reasoning: [{ kind: "reasoning" as const, opaque: `OPAQUE:${step}:${salt}` }],
        toolCalls:
          step % 3 === 0
            ? []
            : [
                {
                  id: `tool-${step}-0`,
                  name: "read_file",
                  input: { path: `src/f${step}.ts` },
                  resultSummary: `summary ${step}`,
                  content: `body ${step} ${salt}`,
                  artifactIds: [`ART-${step}`],
                },
              ],
      };
    });
    const result = builder.buildRequest({
      packet: packet(),
      modelProfile: profile(contextWindow),
      workingMemory: memory({ learnedFacts: [workingNote] }),
      history,
      step: historyLength + 1,
    });
    if (result.status !== "ok") throw new Error(`unexpected ${result.status}`);
    return result;
  }

  /** Everything before working memory (zone 4) and the tail (zone 6). */
  function historyPrefix(result: ReturnType<typeof build>): string[] {
    const cut = result.messages.findIndex((message) => message.zone === 4);
    return result.messages.slice(0, cut).map((message) => JSON.stringify(message));
  }

  it("step N+1 starts with step N up to the end of history, for 20 random histories", () => {
    assert(
      property(integer({ min: 1, max: 14 }), integer({ min: 0, max: 9_999 }), (stepCount, salt) => {
        const first = build(stepCount, salt, 1_000_000, `note at step ${stepCount}`);
        const second = build(stepCount + 1, salt, 1_000_000, `note at step ${stepCount + 1}`);
        const a = historyPrefix(first);
        const b = historyPrefix(second);
        expect(b.slice(0, a.length)).toEqual(a);
        expect(first.zones[3].text).not.toBe(second.zones[3].text);
      }),
      { numRuns: 20, seed: 9 },
    );
  });

  it("rewrites the collapsed history prefix at most once per block, not on every step", () => {
    const window = 1_000_000;
    let rewrites = 0;
    let previous: string[] | null = null;
    for (let count = 1; count <= 40; count += 1) {
      const current = historyPrefix(build(count, 7, window, `n${count}`));
      if (previous !== null && JSON.stringify(current.slice(0, previous.length)) !== JSON.stringify(previous)) {
        rewrites += 1;
      }
      previous = current;
    }
    // 40 steps, verbatim window 16 on a 1M model, blocks of 8: at most (40-16)/8 = 3 rewrites.
    expect(rewrites).toBeLessThanOrEqual(3);
    expect(rewrites).toBeGreaterThan(0);
  });
});
