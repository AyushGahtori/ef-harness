// covers: BUG-035 — the batch-resolve prompt example, the closed schema and the clarify digit rule agree
import { describe, expect, it } from "vitest";
import { BatchResolveV1Schema } from "@ef-harness/shared-contracts";
import { BATCH_RESOLVE_SCHEMA_GUIDE, clarifyIssues, questionDigitProblem } from "../../src/prompts/discovery-prompt-orchestrator.js";
import { loadInferOrAskSkillDigest, parseBatchDocument } from "../../src/prompts/ports.js";
import type { ClarifyRequest } from "../../src/prompts/types.js";

/** The JSON object the batch-resolve prompt shows the model, cut out of the guide text. */
function promptExample(): { proposals: Array<Record<string, unknown>> } {
  const lines = BATCH_RESOLVE_SCHEMA_GUIDE.split("\n");
  const start = lines.indexOf("{");
  const end = lines.indexOf("}", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return JSON.parse(lines.slice(start, end + 1).join("\n")) as { proposals: Array<Record<string, unknown>> };
}

describe("batch-resolve@1 proposal schema against the prompt's own example", () => {
  it("parses the example the prompt shows, with both the closed parser and the zod schema", () => {
    const example = promptExample();
    const parsed = parseBatchDocument(example);
    expect(parsed.kind).toBe("value");
    expect(BatchResolveV1Schema.safeParse(example.proposals[0]).success).toBe(true);
  });

  it("accepts a question_text the model echoes (null or string), and still rejects other extra keys", () => {
    const example = promptExample();
    const proposal = example.proposals[0]!;

    for (const question_text of [null, "How long should drafts be kept?"]) {
      expect(parseBatchDocument({ proposals: [{ ...proposal, question_text }] }).kind).toBe("value");
      expect(BatchResolveV1Schema.safeParse({ ...proposal, question_text }).success).toBe(true);
    }

    const badType = parseBatchDocument({ proposals: [{ ...proposal, question_text: 5 }] });
    expect(badType.kind).toBe("invalid");
    expect(JSON.stringify(badType)).toContain("proposals[0].question_text");

    const unknown = parseBatchDocument({ proposals: [{ ...proposal, invented_key: "x" }] });
    expect(unknown.kind).toBe("invalid");
    expect(BatchResolveV1Schema.safeParse({ ...proposal, invented_key: "x" }).success).toBe(false);
  });
});

describe("clarify digit rule", () => {
  const request: ClarifyRequest = {
    questionId: "Q-RETENTION",
    criterionId: "data.retention",
    quotes: ["Keep the draft for a while"],
    options: [{ id: "opt_keep", label: "Keep it" }] as ClarifyRequest["options"],
    situation: "Keep the draft for a while",
  };
  const value = {
    question_id: "Q-RETENTION",
    criterion: "data.retention",
    text: "Should drafts stay for 30 days, or be deleted at once?",
    options: [{ id: "opt_keep", label: "Keep it", recommended: false }],
    free_text: false,
  };

  it("reports a number that is in neither the situation nor the transcript nor the option set", () => {
    expect(clarifyIssues(value, request)).toEqual([{ path: "text", message: "question invents digit run 30" }]);
  });

  it("allows a number the developer wrote in this thread", () => {
    const fromTranscript = { ...request, transcript: "Keep drafts for 30 days, then remove them." };
    expect(clarifyIssues(value, fromTranscript)).toEqual([]);
  });

  it("allows a number that is in the option set", () => {
    const fromOption = {
      ...request,
      options: [{ id: "opt_keep", label: "Keep it for 30 days" }] as ClarifyRequest["options"],
    };
    expect(clarifyIssues({ ...value, options: [{ id: "opt_keep", label: "x", recommended: false }] }, fromOption)).toEqual([]);
  });

  it("reports a number that appears in none of the allowed text", () => {
    expect(questionDigitProblem("Keep it for 30 days?", "Keep it for 7 days", "")).toBe("question invents digit run 30");
  });
});

describe("harmless variants a cheaper model writes", () => {
  it("are read without another call: camelCase keys, no character offsets, empty keys left out", () => {
    const example = promptExample().proposals[0]!;
    const { criterion, ...rest } = example;
    delete (rest as { question?: unknown }).question;
    for (const key of ["rule", "premises", "delegation", "conflict", "missing_detail"]) delete rest[key];
    const parsed = parseBatchDocument({
      proposals: [{ ...rest, criterionId: criterion, questionId: "Q-1", evidence: [{ turn: "turn-0001", quote: "local only" }] }],
    });
    expect(parsed.kind).toBe("value");
    const proposal = parsed.kind === "value" ? parsed.value.proposals[0] : undefined;
    expect(proposal).toMatchObject({ criterion, question: "Q-1", evidence: [{ turn: "turn-0001", start: 0, end: 10, quote: "local only" }] });
  });

  it("are not suggested by the skill text the prompt includes", () => {
    const digest = loadInferOrAskSkillDigest();
    expect(digest.length).toBeGreaterThan(200);
    expect(digest).not.toMatch(/criterionId|questionId|missingDetail|offsets|## Output/);
  });
});
