import { describe, expect, it } from "vitest";
import { BLOCKED_MESSAGE, dictationPillView, NETWORK_MESSAGE } from "../src/gui/dictation.js";
import {
  DICTATION_HOW_TO_ENABLE,
  DICTATION_OFF_LABEL,
  dictationStatusView,
} from "../src/gui/dictation-status.js";
import { stagePillLabel } from "../src/gui/view-model.js";
import { DEFAULT_STAGE, STAGE_CHOICES, STAGE_WHAT_CHANGES, stageChipLabel, stageRows } from "../src/gui/stage-picker.js";

describe("the stage chip: a name once known, the default otherwise, never loading", () => {
  it("shows the stage's name when harnessd reports one", () => {
    expect(stageChipLabel({ stageLabel: "Production" })).toBe("Stage: Production");
    expect(stageChipLabel({ stageLabel: "Prototype" })).toBe("Stage: Prototype");
  });

  it("shows the default stage, marked as a default, while the stage is unknown", () => {
    expect(DEFAULT_STAGE).toBe("mvp");
    expect(stageChipLabel(undefined)).toBe("Stage: MVP (default)");
    expect(stageChipLabel(null)).toBe("Stage: MVP (default)");
    expect(stageChipLabel(undefined)).not.toMatch(/loading/i);
  });

  it("the view model's stage label is the same chip text", () => {
    expect(stagePillLabel(null)).toBe(stageChipLabel(null));
    expect(stagePillLabel({ stageLabel: "MVP" } as never)).toBe("Stage: MVP");
  });
});

describe("the stage picker: each stage explains itself, in one line", () => {
  it("lists the three stages in order, each with a single explanatory line", () => {
    expect(STAGE_CHOICES.map((choice) => choice.id)).toEqual(["prototype", "mvp", "production"]);
    expect(STAGE_CHOICES.map((choice) => choice.label)).toEqual(["Prototype", "MVP", "Production"]);
    for (const choice of STAGE_CHOICES) {
      expect(choice.line.length).toBeGreaterThan(40);
      expect(choice.line).not.toContain("\n");
    }
  });

  it("describes only what the daemon's stage code does (fewest questions, strict checks, the recommended defaults)", () => {
    const [prototype, mvp, production] = STAGE_CHOICES.map((choice) => choice.line);
    expect(prototype).toMatch(/Fewest questions/);
    expect(prototype).toMatch(/no sign-in/);
    expect(mvp).toMatch(/daily backups kept 30 days/);
    expect(production).toMatch(/strict checks/);
    expect(production).toMatch(/90 days/);
    // Claims the code does not make are not in the copy.
    expect(`${prototype} ${mvp} ${production}`).not.toMatch(/\bmocks?\b|\btests?\b/i);
  });

  it("marks only the current stage, and nothing while the stage is unknown", () => {
    expect(stageRows("mvp").map((row) => [row.id, row.current])).toEqual([
      ["prototype", false],
      ["mvp", true],
      ["production", false],
    ]);
    expect(stageRows(null).some((row) => row.current)).toBe(false);
    expect(stageRows(undefined).some((row) => row.current)).toBe(false);
  });

  it("says what a change does, and that the answers already given stay", () => {
    expect(STAGE_WHAT_CHANGES).toMatch(/^What this changes:/);
    expect(STAGE_WHAT_CHANGES).toMatch(/Answers you already gave stay/);
    expect(STAGE_WHAT_CHANGES).toMatch(/can reopen questions/);
  });
});

describe("the dictation chip: a neutral 'Dictation off' when it is not set up, never a red failure", () => {
  const listening = { kind: "listening" } as const;
  const idle = { kind: "idle" } as const;

  it("no speech API: no chip at all", () => {
    expect(dictationStatusView(idle, false)).toBeNull();
  });

  it("a network failure to the speech service reads as neutral 'Dictation off', with how to turn it on", () => {
    const chip = dictationStatusView({ kind: "failed", message: NETWORK_MESSAGE }, true);
    expect(chip).toMatchObject({ label: DICTATION_OFF_LABEL, listening: false });
    expect(chip?.tone).toBeUndefined();
    expect(chip?.title).toContain(NETWORK_MESSAGE);
    expect(chip?.title).toContain(DICTATION_HOW_TO_ENABLE);
    expect(chip?.label).not.toBe("Dictation failed");
  });

  it("any other failure, and a denied microphone, are also 'Dictation off' and not red", () => {
    expect(dictationStatusView({ kind: "failed", message: "Dictation could not start. Try again." }, true)?.label).toBe(DICTATION_OFF_LABEL);
    const blocked = dictationStatusView({ kind: "blocked", message: BLOCKED_MESSAGE }, true);
    expect(blocked).toMatchObject({ label: DICTATION_OFF_LABEL });
    expect(blocked?.tone).toBeUndefined();
    expect(blocked?.title).toContain(BLOCKED_MESSAGE);
  });

  it("the normal states are unchanged: idle offers to dictate, listening says so", () => {
    expect(dictationStatusView(idle, true)?.label).toBe("Dictate");
    expect(dictationStatusView(listening, true)?.label).toBe("Listening… click to stop");
    expect(dictationStatusView(listening, true)?.listening).toBe(true);
  });

  it("the controller's own view is untouched (the chip is the only change)", () => {
    expect(dictationPillView({ kind: "failed", message: NETWORK_MESSAGE }, true)?.label).toBe("Dictation failed");
  });
});
