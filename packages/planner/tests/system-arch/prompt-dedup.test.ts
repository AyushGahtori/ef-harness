// covers: AREA-PLAN — keeps every requirement id and is at least 25% smaller than the old builder
import { describe, expect, it } from "vitest";
import { buildSynthesisInput } from "../../src/system-arch/synthesizer.js";
import { countTokens } from "../../src/slicer/tokens.js";
import type { SettledRequirement, SynthesisInput } from "../../src/system-arch/types.js";
import { kitchenInput } from "./kitchen-fixture.js";

const SCREENS = ["deck", "matches", "checkout", "profile", "settings", "orders"];
const STATES = ["loading", "empty", "error", "offline", "success", "forbidden"];

/** Expanded spec rows as the pipeline emits them: one shared lead-in per screen, title = first 80 chars of text. */
function requirements(): SettledRequirement[] {
  const out: SettledRequirement[] = [];
  for (const screen of SCREENS) {
    for (const state of STATES) {
      const text = `When the shopper opens the ${screen} screen and it is in the ${state} state, the system shall show the ${state} view for ${screen} with a clear message and a way to continue.`;
      out.push({ id: `REQ-${screen}-${state}`, kind: "spec_item", title: text.slice(0, 80), text, basis: "derived" });
    }
  }
  out.push({ id: "REQ-refund", kind: "edge_case", title: "Refund", text: "A refund after capture reverses the order once.", basis: "explicit" });
  return out;
}

function withRequirements(items: SettledRequirement[]): SynthesisInput {
  return { ...kitchenInput(), requirements: items };
}

/** The builder as it was before T13: per-item cut-offs and the title repeated in front of the text. */
function legacyPrompt(input: SynthesisInput): string {
  const cut = (value: string, max: number): string => {
    const one = value.replace(/\s+/g, " ").trim();
    return one.length <= max ? one : `${one.slice(0, max - 3)}...`;
  };
  return [
    `requirements (${input.requirements.length}):`,
    ...input.requirements.map((item) => `- ${item.id} [${item.kind}]: ${cut(item.title, 200)} — ${cut(item.text, 800)}`),
  ].join("\n");
}

function requirementBlock(prompt: string): string {
  const from = prompt.indexOf("requirements (");
  const to = prompt.indexOf("\nresearch:");
  return prompt.slice(from, to);
}

describe("T13 architect input de-duplication", () => {
  it("keeps every requirement id and is at least 25% smaller than the old builder", () => {
    const input = withRequirements(requirements());
    const block = requirementBlock(buildSynthesisInput(input));
    for (const item of input.requirements) expect(block).toContain(item.id);
    const before = countTokens(legacyPrompt(input));
    const after = countTokens(block);
    expect(after).toBeLessThanOrEqual(before * 0.75);
    expect(block.split("\n").some((line) => line.trimEnd().endsWith("..."))).toBe(false);
  });

  it("states a shared lead-in once per group", () => {
    const block = requirementBlock(buildSynthesisInput(withRequirements(requirements())));
    expect(block).toContain('starting "When the shopper opens the');
    expect(block.match(/When the shopper opens the/g)?.length ?? 0).toBeLessThanOrEqual(SCREENS.length + 1);
  });

  it("never cuts an item mid-text, however long", () => {
    const long = "The system shall ".concat("keep a very long statement about retention and audit. ".repeat(60)).trim();
    const input = withRequirements([{ id: "REQ-long", kind: "rule", title: "Long", text: long, basis: "explicit" }]);
    expect(requirementBlock(buildSynthesisInput(input))).toContain(long);
  });

  it("drops whole lowest-relevance items over budget and lists their ids", () => {
    const many: SettledRequirement[] = Array.from({ length: 3_000 }, (_, index) => ({
      id: `REQ-${String(index).padStart(4, "0")}`,
      kind: index % 2 === 0 ? "spec_item" : "edge_case",
      title: `Item ${String(index)}`,
      text: `Distinct statement number ${String(index)} about subject${String(index)} that stands alone in this list of requirements.`,
      basis: index % 3 === 0 ? "explicit" : "proposed",
    }));
    const prompt = buildSynthesisInput(withRequirements(many));
    const block = requirementBlock(prompt);
    expect(block).toContain("omitted (");
    // every id is either listed or in the omitted line
    for (const item of many.slice(0, 20)) expect(block).toContain(item.id);
    expect(block).toContain("REQ-2999");
    const omittedLine = block.split("\n").find((line) => line.startsWith("omitted (")) ?? "";
    expect(omittedLine.split(":").slice(1).join(":")).toContain("REQ-2999");
    // explicit spec items survive before proposed edge cases
    expect(block).toContain("- REQ-0000:");
    expect(block.split("\n").some((line) => line.trimEnd().endsWith("..."))).toBe(false);
  });
});
