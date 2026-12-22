// covers: AREA-DISCOVERY — P9: answers that disagree are asked about when the second one is given
import { describe, expect, it } from "vitest";
import { newAnswerClash } from "../../src/discovery/answer-clash.js";

function runtime(answers: readonly (readonly [string, string])[]) {
  const meta = new Map<string, string>();
  return {
    stateDb: { getMeta: (key: string) => meta.get(key) ?? null, setMeta: (key: string, value: string) => void meta.set(key, value) },
    discovery: {
      repo: {
        listDecisions: () => answers.map(([criterion, value], index) => ({ id: `D${String(index)}`, title: criterion, text: value, fields: { criterion, value, status: "settled" } })),
      },
    },
  } as never;
}

describe("answers that disagree", () => {
  it("shows both answers side by side, once", () => {
    const project = runtime([["actors.roles", "Single shared user role with no login"], ["data.permissions", "Ownership"]]);
    const question = newAnswerClash(project);
    expect(question).toContain("Single shared user role with no login");
    expect(question).toContain("Ownership");
    expect(question).toContain("Which is right?");
    expect(newAnswerClash(project)).toBeNull();
  });

  it("says nothing when the answers agree", () => {
    expect(newAnswerClash(runtime([["actors.roles", "Admin and member"], ["auth.method", "Email sign-in"]]))).toBeNull();
    expect(newAnswerClash(runtime([["actors.roles", "Single shared user role with no login"], ["data.entities", "Tasks"]]))).toBeNull();
  });
});
